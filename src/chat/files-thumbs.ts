// files-thumbs.ts — what the files panel's grid may ask for as a thumbnail, the cache of what came back, and the queue that keeps the asking lazy and small (docs/spec/FILE_THUMBNAILS.md, "The chat page" and "What the panel may ask for").

// Pure of the DOM and of `chrome`: the loader takes the command, the current listing and the capability as functions, so
// every rule here (what may be asked, how many at once, what a late answer does, what is held) runs in a fast node test.
// The tile that draws a picture is `GridView` (files-views.tsx); the loader of one session's files is `FilesTree.thumbs`
// (files-panel.tsx).

import { signal, type ReadonlySignal } from "@preact/signals";
import type { CommandResult, FileListEntry } from "../session/session-host";
import { imageHeader } from "../session/image-header";
import { IMAGE_MAX_BYTES, IMAGE_SIDE } from "../session/files-image-serve";
import { fileKindOf } from "./files-kinds";
import { join } from "./files-rows";

/** The extensions of the rasters the runtime decodes; the runtime decides by magic bytes, this only decides whether to ASK. */
export const THUMB_EXTS: readonly string[] = ["png", "jpg", "jpeg", "gif", "webp", "bmp"];
/** The longest side a runtime's thumbnail may have, in px (the runtime's `THUMB_SIDE`): a picture whose header claims more is not drawn. */
export const THUMB_SIDE_MAX = 160;
/** The most characters of a data URL that is drawn: the runtime's 64 KiB, with its small allowance for the `data:` prefix. */
export const THUMB_URL_MAX = 64 * 1024 + 64;
/** The most characters of a data URL the file viewer draws: the runtime's `IMAGE_MAX_BYTES` as base64, with the same allowance. */
export const IMAGE_URL_MAX = Math.ceil(IMAGE_MAX_BYTES / 3) * 4 + 64;
/** How many requests one runtime has unanswered at once. */
export const THUMB_WINDOW = 4;
/** How many pictures (or refusals) a cache holds. */
export const THUMB_CACHE_ENTRIES = 200;
/** How many characters of data URLs a cache holds: 8 MiB. */
export const THUMB_CACHE_BYTES = 8 * 1024 * 1024;
/** How long a request may stay unanswered before its slot is freed and its tile keeps the icon, in ms. */
export const THUMB_ASK_TIMEOUT_MS = 35_000;

/** A picture the runtime drew, as the panel keeps and draws it: only the fields this client has checked. */
export interface Thumb {
    image: string;
    width: number;
    height: number;
    /** the file's own pixel size, from its header */
    source: { width: number; height: number };
}

/** What a tile asks of its source of pictures. */
export interface ThumbSource {
    /** whether a tile for `entry` may carry a picture at all: the runtime can draw one and the entry is a file it may ask for */
    may(entry: FileListEntry): boolean;
    /** the picture held for a tile, `"refused"` when the file was asked for and nothing was drawn, undefined when neither */
    view(path: string, entry: FileListEntry): Thumb | "refused" | undefined;
    /** the tile came near the view: ask, when it may and nothing is held */
    want(path: string): void;
    /** the tile left the view: a request not yet sent is dropped */
    unwant(path: string): void;
    /** the browser could not decode what was drawn: keep the icon and do not ask again */
    refuse(path: string, entry: FileListEntry): void;
}

/** Whether a shown name or path carries a masked segment (`[REDACTED:<kind>]`): the listing's mark of a name made of a secret. */
export const isMasked = (nameOrPath: string): boolean => /\[REDACTED:[^\]]*\]/.test(nameOrPath);

/**
 * Whether the panel may ask for a thumbnail of `entry`: the runtime lists `fileThumbnails`, the entry is a file the listing
 * does not mark hidden or masked (`FileListEntry` has no masked field: a masked entry is one whose shown name has a
 * `[REDACTED:<kind>]` segment), and its extension is one the runtime decodes.
 * @param entry a listed entry
 * @param capable whether the runtime lists `fileThumbnails`
 */
export function mayAskThumbnail(entry: Pick<FileListEntry, "name" | "kind" | "hidden">, capable: boolean): boolean {
    if (!capable || entry.kind !== "file" || entry.hidden || isMasked(entry.name)) return false;
    if (fileKindOf(entry) !== "image") return false;
    return THUMB_EXTS.includes(entry.name.slice(entry.name.lastIndexOf(".") + 1).toLowerCase());
}

/**
 * The files a listing of folder `dir` shows, by shown path: each file whose name no other entry shares, and the one file of a
 * handle folder (`only`) as its own row, unless the folder is hidden. A name two entries share is left out: the runtime
 * refuses a path through it.
 * @param dir the shown path of the folder listed (`""` the root)
 * @param entries its listing
 */
export function listedFiles(dir: string, entries: readonly FileListEntry[]): Map<string, FileListEntry> {
    const count = new Map<string, number>();
    for (const e of entries) count.set(e.name, (count.get(e.name) ?? 0) + 1);
    const out = new Map<string, FileListEntry>();
    for (const e of entries) {
        if (count.get(e.name) !== 1) continue;
        if (e.kind === "file") out.set(join(dir, e.name), e);
        else if (e.only?.kind === "file" && !e.hidden) out.set(join(join(dir, e.name), e.only.name), e.only as FileListEntry);
    }
    return out;
}

/** The cache key of a file as the listing showed it: its path with its size and time, so a file that changed misses. */
export const thumbKey = (path: string, size: number, mtimeMs: number): string => `${path}\u0000${size}\u0000${mtimeMs}`;
const pathOfKey = (key: string): string => key.slice(0, key.indexOf("\u0000"));
const parentOf = (p: string): string => p.slice(0, Math.max(0, p.lastIndexOf("/")));

const IMAGE_URL = /^data:image\/(?:webp|jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/;

/**
 * The picture an answer carries, or null when it must not be drawn (docs/spec/FILE_THUMBNAILS.md, rows 17 to 19): a runtime
 * is untrusted input. The image must be a `webp`, `jpeg` or `png` data URL of clean base64 and at most 64 KiB of
 * characters, and its OWN header (not the answer's `width` and `height`) must name a size within the runtime's bound.
 * @param t the answer's data, unchecked
 */
export const checkThumbnail = (t: unknown): CheckedPicture | null => checkPicture(t, THUMB_SIDE_MAX, THUMB_URL_MAX);

/** The same check for the file viewer's picture (`files.image`), at that command's bounds. */
export const checkFileImage = (t: unknown): CheckedPicture | null => checkPicture(t, IMAGE_SIDE, IMAGE_URL_MAX);

/** A picture that passed the check, with the file's size and time it was drawn from. */
export type CheckedPicture = Thumb & { size: number; mtimeMs: number };

/** {@link checkThumbnail} for any bound on the side (px) and on the data URL (characters). */
function checkPicture(t: unknown, sideMax: number, urlMax: number): CheckedPicture | null {
    const a = t as { image?: unknown; size?: unknown; mtimeMs?: unknown; source?: { width?: unknown; height?: unknown } } | null;
    if (!a || typeof a !== "object" || typeof a.image !== "string" || a.image.length > urlMax) return null;
    const m = IMAGE_URL.exec(a.image);
    if (!m || m[1].length % 4 !== 0) return null;
    if (typeof a.size !== "number" || typeof a.mtimeMs !== "number" || !Number.isFinite(a.size) || !Number.isFinite(a.mtimeMs)) return null;
    let bytes: Uint8Array;
    try { const bin = atob(m[1]); bytes = new Uint8Array(bin.length); for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i); } catch { return null; }
    const h = imageHeader(bytes);
    if (!h || h.format === "gif" || h.format === "bmp" || h.width > sideMax || h.height > sideMax) return null;
    const sw = a.source?.width, sh = a.source?.height;
    const source = typeof sw === "number" && typeof sh === "number" && sw > 0 && sh > 0 && Number.isFinite(sw) && Number.isFinite(sh) ? { width: Math.round(sw), height: Math.round(sh) } : null;
    return { image: a.image, width: h.width, height: h.height, source: source ?? { width: h.width, height: h.height }, size: a.size, mtimeMs: a.mtimeMs };
}

type Held = { thumb: Thumb } | { refused: true };

/**
 * What a session's panel holds of thumbnails: pictures and refusals by path, size and time, at most `THUMB_CACHE_ENTRIES`
 * entries and `THUMB_CACHE_BYTES` characters of data URLs, the one drawn least recently going first.
 */
export class ThumbCache {
    // state: cache — refetchable; dropped with the folder, the session and the runtime, and lost with the page
    private readonly held = new Map<string, Held & { bytes: number }>();
    private bytes = 0;

    constructor(readonly maxEntries = THUMB_CACHE_ENTRIES, readonly maxBytes = THUMB_CACHE_BYTES) {}

    /** How many entries are held. */
    get size(): number { return this.held.size; }
    /** How many characters of data URLs are held. */
    get weight(): number { return this.bytes; }
    /** Whether `key` is held; does not count as drawing it. */
    has(key: string): boolean { return this.held.has(key); }
    /** The paths held, in the order drawn least recently first. */
    paths(): string[] { return [...this.held.keys()].map(pathOfKey); }

    /** The entry for `key`, which now counts as the one drawn most recently. */
    get(key: string): Held | undefined {
        const v = this.held.get(key);
        if (!v) return undefined;
        this.held.delete(key);
        this.held.set(key, v);
        return v;
    }

    /** Hold a picture or a refusal; the least recently drawn go while either bound is passed. A picture over the byte bound alone is not held. */
    set(key: string, value: Held): void {
        const bytes = "thumb" in value ? value.thumb.image.length : 0;
        this.delete(key);
        if (bytes > this.maxBytes) return;
        this.held.set(key, { ...value, bytes });
        this.bytes += bytes;
        for (const k of this.held.keys()) {
            if (this.held.size <= this.maxEntries && this.bytes <= this.maxBytes) break;
            if (k !== key || this.held.size > 1) this.delete(k);
        }
    }

    /** Drop one entry. */
    delete(key: string): void {
        const v = this.held.get(key);
        if (!v) return;
        this.bytes -= v.bytes;
        this.held.delete(key);
    }

    /** Drop every entry `pred` names, by its path and its whole key. @returns how many went */
    dropWhere(pred: (path: string, key: string) => boolean): number {
        let n = 0;
        for (const k of [...this.held.keys()]) if (pred(pathOfKey(k), k)) { this.delete(k); n++; }
        return n;
    }

    /** Drop everything. */
    clear(): void { this.held.clear(); this.bytes = 0; }
}

/** The loaders of each runtime that still have a request out: `THUMB_WINDOW` is a limit on their SUM, so a session switched away from does not free the runtime's slots early. */
const lanes = new Map<string, Set<ThumbLoader>>();   // state: plumbing — a loader leaves its lane when it has nothing in flight and is cleared

/** What a {@link ThumbLoader} is given. */
export interface ThumbLoaderDeps {
    /** the runtime's name: the unit "four at a time" counts in */
    lane: string;
    /** whether the runtime lists `fileThumbnails` (read each time: a runtime's capabilities change) */
    capable(): boolean;
    /** the file the CURRENT listing of an open folder shows at a shown path, undefined when it shows none */
    listed(path: string): FileListEntry | undefined;
    /** send `files.thumbnail` for a shown path */
    ask(path: string): Promise<CommandResult<"files.thumbnail">>;
    /** wall-clock cap on one request, in ms (default `THUMB_ASK_TIMEOUT_MS`) */
    timeoutMs?: number;
}

/**
 * The lazy loader of one session's thumbnails: tiles say which paths they want, at most four requests per runtime are out,
 * and an answer is kept only when its path is still listed, not hidden and still the file that was asked for.
 */
export class ThumbLoader implements ThumbSource {
    readonly cache: ThumbCache;
    /** bumped whenever a picture, a refusal or a drop changes what a tile shows */
    private readonly _rev = signal(0);
    // state: plumbing — the paths wanted and not yet sent (insertion order), and the requests out
    private readonly queue = new Set<string>();
    private readonly out = new Set<string>();
    private gen = 0;

    constructor(private readonly deps: ThumbLoaderDeps, cache = new ThumbCache()) { this.cache = cache; }

    /** Read in a render so the tile is redrawn when what it shows changes. */
    get rev(): ReadonlySignal<number> { return this._rev; }
    /** Requests out now. */
    get inFlight(): number { return this.out.size; }
    /** Paths wanted and waiting for a slot. */
    get waiting(): string[] { return [...this.queue]; }

    may(entry: FileListEntry): boolean { return mayAskThumbnail(entry, this.deps.capable()); }

    view(path: string, entry: FileListEntry): Thumb | "refused" | undefined {
        void this._rev.value;
        if (!this.may(entry) || isMasked(path)) return undefined;
        const v = this.cache.get(thumbKey(path, entry.size, entry.mtimeMs));
        return v ? ("thumb" in v ? v.thumb : "refused") : undefined;
    }

    want(path: string): void {
        const cur = this.deps.listed(path);
        if (!cur || !this.may(cur) || isMasked(path)) return;
        if (this.cache.has(thumbKey(path, cur.size, cur.mtimeMs)) || this.out.has(path)) return;
        this.queue.add(path);
        this.pump();
    }

    unwant(path: string): void { this.queue.delete(path); }

    refuse(path: string, entry: FileListEntry): void {
        this.cache.set(thumbKey(path, entry.size, entry.mtimeMs), { refused: true });
        this.bump();
    }

    /** Drop the pictures and refusals of one path (the person's own hide, rename or delete) and any request still waiting for it. */
    dropPath(path: string): void {
        this.queue.delete(path);
        if (this.cache.dropWhere((p) => p === path)) this.bump();
    }

    /**
     * The listing of `dir` changed: drop what it no longer allows. A path no longer listed, now hidden, or whose size or time
     * moved loses its entry and any waiting request, at once and before any new request.
     */
    reconcile(dir: string, entries: readonly FileListEntry[]): void {
        const now = listedFiles(dir, entries);
        const owned = (p: string): boolean => {
            const parent = parentOf(p);
            if (parent === dir) return true;
            const handle = entries.find((e) => join(dir, e.name) === parent);
            return !!handle && handle.kind === "dir" && handle.only != null;
        };
        const keep = new Set<string>();
        for (const [p, e] of now) if (!e.hidden && !isMasked(p)) keep.add(thumbKey(p, e.size, e.mtimeMs));
        const dropped = this.cache.dropWhere((p, k) => owned(p) && !keep.has(k));
        for (const p of [...this.queue]) if (owned(p) && !keep.has(thumbKey(p, now.get(p)?.size ?? -1, now.get(p)?.mtimeMs ?? -1))) this.queue.delete(p);
        if (dropped) this.bump();
    }

    /** A folder was closed: everything it held goes, and so does any request waiting for it. */
    dropFolder(dir: string): void {
        const under = (p: string): boolean => parentOf(p) === dir || parentOf(p).startsWith(`${dir}/`);
        for (const p of [...this.queue]) if (under(p)) this.queue.delete(p);
        if (this.cache.dropWhere(under)) this.bump();
    }

    /** The session or the runtime changed, or the panel went: forget everything; answers still on their way are discarded. */
    clear(): void {
        this.gen++;
        this.queue.clear();
        this.cache.clear();
        this.bump();
    }

    private bump(): void { this._rev.value++; }

    private lane(): Set<ThumbLoader> {
        let s = lanes.get(this.deps.lane);
        if (!s) lanes.set(this.deps.lane, s = new Set());
        return s;
    }

    private pump(): void {
        const lane = this.lane();
        lane.add(this);
        const used = () => { let n = 0; for (const l of lane) n += l.out.size; return n; };
        while (used() < THUMB_WINDOW && this.queue.size) {
            const [path] = this.queue;
            this.queue.delete(path);
            const cur = this.deps.listed(path);
            if (!cur || !this.may(cur) || isMasked(path) || this.cache.has(thumbKey(path, cur.size, cur.mtimeMs))) continue;
            void this.send(path);
        }
        if (this.out.size === 0 && this.queue.size === 0) lane.delete(this);
        if (lane.size === 0) lanes.delete(this.deps.lane);
    }

    private async send(path: string): Promise<void> {
        const gen = this.gen;
        this.out.add(path);
        const cap = this.deps.timeoutMs ?? THUMB_ASK_TIMEOUT_MS;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let r: CommandResult<"files.thumbnail"> | null;
        try {
            r = await Promise.race([
                this.deps.ask(path),
                new Promise<null>((res) => { timer = setTimeout(() => res(null), cap); }),
            ]);
        } catch { r = null; } finally { if (timer) clearTimeout(timer); }
        this.out.delete(path);
        try { if (gen === this.gen) this.take(path, r); } finally { this.pumpAll(); }
    }

    /** Keep an answer, or discard it: only a path still listed, not hidden and not changed is ever cached. */
    private take(path: string, r: CommandResult<"files.thumbnail"> | null): void {
        const cur = this.deps.listed(path);
        if (!cur || !this.may(cur) || isMasked(path)) return;   // gone, hidden or no longer asked for: a late answer is discarded and never cached
        const key = thumbKey(path, cur.size, cur.mtimeMs);
        const t = r && r.ok ? checkThumbnail(r.data) : null;
        if (t && thumbKey(path, t.size, t.mtimeMs) !== key) {
            // The picture is of another version than the one listed: it is not drawn, and the listing's version is not asked again.
            this.cache.set(key, { refused: true });
        } else if (t) {
            this.cache.set(key, { thumb: { image: t.image, width: t.width, height: t.height, source: t.source } });
        } else {
            this.cache.set(key, { refused: true });
        }
        this.bump();
    }

    private pumpAll(): void {
        const lane = lanes.get(this.deps.lane);
        for (const l of [...(lane ?? [])]) l.pump();
        this.pump();
    }
}

/** A source of fixed pictures, for the gallery: `pictures` by shown path, `"refused"` for a file asked for and not drawn. Asks nothing. */
export function fixedThumbs(pictures: Readonly<Record<string, Thumb | "refused">>): ThumbSource {
    return {
        may: (e) => mayAskThumbnail(e, true),
        view: (p, e) => (mayAskThumbnail(e, true) ? pictures[p] : undefined),
        want: () => undefined, unwant: () => undefined, refuse: () => undefined,
    };
}
