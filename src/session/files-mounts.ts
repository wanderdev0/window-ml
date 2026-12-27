// files-mounts.ts — the files panel over a folder on disk: the read-only panel mounts a runtime holds for its sessions'
// `files.list`, `files.thumbnail` and `files.preview` of a root (FILE_ATTACHMENTS.md, "The browser over a folder on
// disk (item 8's slice)").

import { HostError, READ_CHUNK, bytesOf, hostMtimeMs, type HostBasis, type HostClient, type HostMount, type HostMountFacts } from "../shell/host-protocol";
import { resolveHidden, type HideEntry } from "../files-hide";
import { isBinary } from "./cell-edits";
import { MOUNT_SENTENCE } from "./files-mount-say";
import { PREVIEW_SENTENCE } from "./files-preview";
import { PREVIEW_QUEUE_MAX, PREVIEW_READ_TIMEOUT_MS, isZip } from "./files-preview-serve";
import { THUMB_HEAD_BYTES, THUMB_PIXELS_MAX, THUMB_SENTENCE, THUMB_SOURCE_MAX, isPictureImage, isPictureSide, pictureFit, tooLargeBytes, tooLargePixels, type PictureKind, type ThumbDrawRequest, type ThumbDrawn } from "./files-thumb-serve";
import { imageHeader } from "./image-header";
import type { FileListEntry, FilePreview, FileThumbnail, FilesListing, FilesMountRoot, SheetPreview } from "./session-host";
import { XLSX_BOUNDS, type XlsxReply } from "./xlsx-wire";

/** At most this many panel mounts per runtime, well under the host's 64 per connection; past it the least recently
 *  listed one is released first (proposed figure). */
export const PANEL_MOUNTS_MAX = 16;

/** At most this many thumbnails of one listing page of a mount; a request past it answers `unavailable` (proposed). */
export const MOUNT_THUMBS_PER_PAGE = 64;

/** The host's own `fetch` cap (window-ml-host PROTOCOL.md, `fetch`): a file over it has no byte that can be read. */
export const HOST_FETCH_CAP = 64 * 1024 * 1024;

/** At most this many entries of one listing page, whatever `limit` the caller asks. */
const MOUNT_PAGE_MAX = 500;
/** At most this many thumbnails or previews of mounts read from the host at once, per runtime. */
const MOUNT_READS_IN_FLIGHT = 4;
/** At most this many cursors kept per runtime; the oldest is forgotten first. */
const MOUNT_CURSORS_MAX = 1024;

export { MOUNT_SENTENCE };

/** The host calls a panel mount uses, and nothing else: no `store`, `remove`, `rename` or `put`. */
export type PanelHostClient = Pick<HostClient, "mount" | "unmount" | "list" | "stat" | "fetch" | "isClosed">;

/** The host local to this runtime over its native port, while one is connected with `hello.mounts`, and the roots it
 *  was configured with, in settings order. A host reached over the hub is never one. */
export interface PanelHost {
    client: PanelHostClient;
    /** `given` is the settings' path (the name comes from it); `path` the host's realpath (what is mounted). */
    roots: readonly { given: string; path: string }[];
}

/** One judged workbook to read: `read` gives bytes of the file as it was judged and nothing once `signal` aborts, which
 *  it does at `deadline` (ms since the epoch). */
export interface BookRequest { session: string; size: number; sheet?: number; deadline: number; signal: AbortSignal; read: (offset: number, length: number) => Promise<Uint8Array> }
/** The masked sheet of a workbook, the reader's refusal, or null when it could not be read. */
export type BookRead = { table: SheetPreview } | Extract<XlsxReply, { none: unknown }> | null;

/** What `PanelMounts` reads from the runtime. */
export interface PanelMountsDeps {
    /** The local host, or null when none is connected or it has no mount calls. May connect one. */
    host(): Promise<PanelHost | null>;
    /** Run one host exchange counted as in flight, so the port is not closed for idleness under it. */
    hold<T>(fn: () => Promise<T>): Promise<T>;
    /** The stamp the host knows a chat session by (PROTOCOL.md, "The session is the worker's stamp"). */
    stamp(hash: string): string;
    /** The hide rules binding a session, session layer first; undefined while they are not known (refuse then). */
    hideEntries(hash: string): Promise<readonly HideEntry[] | undefined>;
    /** The secret mask a preview's text passes before it leaves the worker; null when it cannot be applied. */
    mask(text: string): Promise<string | null>;
    /** Draw a thumbnail from a file's bytes, in the offscreen worker that draws a shelf file's. */
    draw(req: ThumbDrawRequest): Promise<ThumbDrawn>;
    /** Read a workbook in the offscreen document, which masks its strings with the session's forms. */
    book(req: BookRequest): Promise<BookRead>;
}

/** An answer of the mount half, shaped as the shelf's server answers are. */
export type MountAnswer<T> = { ok: T } | { fail: "invalid" | "not-found" | "forbidden" | "unsupported" | "failed" | "unavailable"; message: string };
type Fail = Exclude<MountAnswer<never>, { ok: unknown }>;

/** The roots' shown names, A ruling: the last path segment only, a number suffix in settings order for a repeat
 *  (`work`, `work (2)`). No parent segment is ever part of a name.
 * @param roots absolute paths, in settings order
 */
export function rootNames(roots: readonly string[]): string[] {
    const seen = new Map<string, number>();
    return roots.map((r) => {
        const segs = String(r).split(/[/\\]+/).filter(Boolean);
        const last = segs[segs.length - 1] ?? "folder";
        const n = (seen.get(last) ?? 0) + 1;
        seen.set(last, n);
        return n === 1 ? last : `${last} (${n})`;
    });
}

/** The credential files a default holds at a root's top (POLICIES.md, `default:credential-files`). */
const CREDENTIAL_FILES = [".netrc", ".git-credentials", ".pgpass"];

/**
 * The hide verdict on a REAL path of a mount: the session's and the global rules, then the defaults, and the credential
 * files at the mount root's top (which `resolveHidden` holds only at the browser copy's roots).
 * @param realPath the mount's realpath joined to host-listed names
 * @param root the mount's realpath
 * @param entries the session's hide rules
 */
export function mountHideVerdict(realPath: string, root: string, entries: readonly HideEntry[]): { hiddenBy: string; unhide: "remove" | "show" } | null {
    const r = resolveHidden(realPath, entries);
    if (r.hidden) {
        const by = r.by ?? "";
        const e = entries.find((x) => x.id === by);
        return { hiddenBy: by, unhide: e && e.layer === "session" && e.effect === "hide" && e.source === realPath ? "remove" : "show" };
    }
    // A `show` that decided keeps the file visible; only an undecided path meets the root-top default.
    if (r.by === undefined) {
        const at = realPath.lastIndexOf("/");
        if (CREDENTIAL_FILES.includes(realPath.slice(at + 1)) && realPath.slice(0, at) === root) return { hiddenBy: "default:credential-files", unhide: "show" };
    }
    return null;
}

/** Whether a mount-relative path goes through a `.git` component, in any case. */
const throughGit = (path: string): boolean => path.split("/").some((s) => s.toLowerCase() === ".git");

/** A fresh opaque token: 128 random bits, base64url. */
function mint(): string {
    const b = new Uint8Array(16);
    crypto.getRandomValues(b);
    return btoa(String.fromCharCode(...b)).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** The host error's code, or undefined for anything else. */
const codeOf = (e: unknown): string | undefined => (e instanceof HostError || (e && typeof e === "object" && "code" in e) ? String((e as { code: unknown }).code) : undefined);

/** One token: one root of one session on one host connection, and the mount behind it once listed. */
interface Rec {
    token: string;
    hash: string;
    index: number;
    root: string;
    client: PanelHostClient;
    mount?: HostMount;
    mounting?: Promise<HostMount>;
    lastListed: number;
    /** per directory, the paths thumbnailed since its last listing */
    thumbs: Map<string, Set<string>>;
}

/** A limit on how many reads run at once, the rest waiting in order. */
class Gate {
    private running = 0;
    private readonly waiting: (() => void)[] = [];
    constructor(private readonly max: number) {}
    async run<T>(fn: () => Promise<T>): Promise<T> {
        if (this.running >= this.max) await new Promise<void>((r) => this.waiting.push(r));
        else this.running++;
        try { return await fn(); } finally { const next = this.waiting.shift(); if (next) next(); else this.running--; }
    }
}

/** Thrown inside a read to answer with a refusal. */
class Refuse extends Error { constructor(readonly answer: Fail) { super(answer.message); } }
const refuse = (fail: Fail["fail"], message: string): never => { throw new Refuse({ fail, message }); };

/** The panel mounts of one runtime: tokens, the host mounts behind them, cursors, the cap and the change hint. State in
 *  worker memory: it dies with the worker, and every token is unknown after that. */
export class PanelMounts {
    // state: plumbing — tokens die with the worker or the host connection; the panel lists the roots again.
    private readonly tokens = new Map<string, Rec>();
    // state: plumbing — the live token of each session's root, so a repeat roots listing keeps it.
    private readonly byRoot = new Map<string, string>();
    // state: plumbing — opaque cursors, bound to a session, a token and a path.
    private readonly cursors = new Map<string, { hash: string; token: string; path: string; offset: number }>();
    // state: plumbing — the roots each session has listed, for the change hint; kept past a token's drop, until release.
    private readonly listed = new Map<string, Set<string>>();
    private readonly gate = new Gate(MOUNT_READS_IN_FLIGHT);
    private readonly books = new Gate(1);
    private booksAdmitted = 0;   // state: plumbing — workbook previews between admission and answer
    private clock = 0;

    constructor(private readonly deps: PanelMountsDeps) {}

    /** The roots listing for one session's person's command: `[{ token, name }]`, or absent with no local host or no
     *  root. Mounts nothing. */
    async roots(hash: string): Promise<FilesMountRoot[] | undefined> {
        let host: PanelHost | null;
        try { host = await this.deps.host(); } catch { return undefined; }
        if (!host || host.client.isClosed || !host.roots.length) return undefined;
        const names = rootNames(host.roots.map((r) => r.given));
        return host.roots.map((r, index) => {
            const key = `${hash}\0${index}`;
            const had = this.byRoot.get(key);
            const rec = had !== undefined ? this.tokens.get(had) : undefined;
            if (rec && rec.client === host.client && !rec.client.isClosed && rec.root === r.path) return { token: rec.token, name: names[index] };
            if (rec) this.drop(rec, true);
            const token = mint();
            this.tokens.set(token, { token, hash, index, root: r.path, client: host.client, lastListed: 0, thumbs: new Map() });
            this.byRoot.set(key, token);
            return { token, name: names[index] };
        });
    }

    /** One page of one directory of a root, by token. */
    async list(hash: string, token: string, path: string, opts: { cursor?: string; limit?: number; detail?: boolean }): Promise<MountAnswer<FilesListing>> {
        const rec = this.find(hash, token);
        if (!rec) return { fail: "invalid", message: MOUNT_SENTENCE.unknown };
        let offset = 0;
        if (opts.cursor !== undefined) {
            const c = this.cursors.get(opts.cursor);
            if (!c || c.hash !== hash || c.token !== token || c.path !== path) return { fail: "invalid", message: MOUNT_SENTENCE.cursor };
            offset = c.offset;
        }
        return this.answer(rec, async () => {
            rec.lastListed = ++this.clock;
            rec.thumbs.delete(path);
            const mount = await this.ensureMount(rec);
            // Not for a token dropped meanwhile: a release that ran first has already forgotten the session.
            if (this.tokens.get(rec.token) === rec) this.listed.set(hash, (this.listed.get(hash) ?? new Set()).add(mount.path));
            const entries = await this.deps.hideEntries(hash);
            if (!entries) refuse("unavailable", MOUNT_SENTENCE.unavailable);
            const limit = Math.max(1, Math.min(MOUNT_PAGE_MAX, opts.limit ?? MOUNT_PAGE_MAX));
            const page = await this.deps.hold(() => rec.client.list(this.deps.stamp(hash), mount.id, path, offset, limit));
            const dir = path === "" ? mount.path : `${mount.path}/${path}`;
            const out: FileListEntry[] = [];
            for (const e of page.entries ?? []) {
                const name = String(e.name);
                if (!name || name === "." || name === ".." || /[/\\\0]/.test(name)) continue;
                const verdict = mountHideVerdict(`${dir}/${name}`, mount.path, entries!);
                out.push({
                    name, kind: e.kind === "dir" ? "dir" : "file",
                    size: e.kind === "dir" ? 0 : Math.max(0, Number(e.size) || 0),
                    mtimeMs: hostMtimeMs(e.mtimeNs),
                    hidden: verdict !== null, readonly: true,
                    ...(opts.detail && verdict ? { hiddenBy: verdict.hiddenBy, unhide: verdict.unhide } : {}),
                });
            }
            const listing: FilesListing = { entries: out, ...(opts.detail ? { detail: true as const } : {}) };
            const read = (page.entries ?? []).length;
            if (page.more && read > 0) listing.next = this.cursor({ hash, token, path, offset: offset + read });
            return { ok: listing };
        });
    }

    /** A thumbnail of one file of a root, by token. */
    async thumbnail(hash: string, token: string, path: string): Promise<MountAnswer<FileThumbnail>> {
        const rec = this.find(hash, token);
        if (!rec) return { fail: "invalid", message: MOUNT_SENTENCE.unknown };
        if (throughGit(path)) return { fail: "forbidden", message: MOUNT_SENTENCE.protected };
        const at = path.lastIndexOf("/");
        const dir = at < 0 ? "" : path.slice(0, at);
        let seen = rec.thumbs.get(dir);
        if (!seen) rec.thumbs.set(dir, (seen = new Set()));
        if (!seen.has(path)) {
            if (seen.size >= MOUNT_THUMBS_PER_PAGE) return { fail: "unavailable", message: MOUNT_SENTENCE.pageFull };
            seen.add(path);
        }
        return this.picture(rec, path, "tile");
    }

    /** The file viewer's picture of one file of a root, by token (`files.image`): one file a person opened, so it takes
     *  no place of a listing page's thumbnails. */
    async image(hash: string, token: string, path: string): Promise<MountAnswer<FileThumbnail>> {
        const rec = this.find(hash, token);
        if (!rec) return { fail: "invalid", message: MOUNT_SENTENCE.unknown };
        if (throughGit(path)) return { fail: "forbidden", message: MOUNT_SENTENCE.protected };
        return this.picture(rec, path, "image");
    }

    /** One file of a root drawn as `kind`, judged, bounded and checked as the shelf's server does (files-thumb-serve.ts). */
    private picture(rec: Rec, path: string, kind: PictureKind): Promise<MountAnswer<FileThumbnail>> {
        return this.answer(rec, () => this.gate.run(async () => {
            const { basis, size, mount } = await this.judged(rec, path, THUMB_SOURCE_MAX, (n) => tooLargeBytes(n));
            const headLen = Math.min(size, THUMB_HEAD_BYTES);
            const head = await this.read(rec, mount, path, basis, 0, headLen, THUMB_SOURCE_MAX);
            const header = imageHeader(head);
            if (!header) refuse("unsupported", THUMB_SENTENCE.noRaster);
            if (header!.width * header!.height > THUMB_PIXELS_MAX) refuse("invalid", tooLargePixels(header!.width * header!.height));
            const all = new Uint8Array(size);
            all.set(head);
            let got = head.length;
            if (got === headLen && got < size) got += (await this.read(rec, mount, path, basis, got, size - got, THUMB_SOURCE_MAX, all.subarray(got))).length;
            const turned = header!.orientation !== undefined && header!.orientation >= 5;
            const shown = turned ? { width: header!.height, height: header!.width } : { width: header!.width, height: header!.height };
            let drawn: ThumbDrawn | undefined;
            try { drawn = await this.deps.draw({ bytes: got === size ? all.buffer : all.buffer.slice(0, got), ...pictureFit(shown.width, shown.height, kind), ...(kind === "tile" ? {} : { kind }) }); }
            catch { refuse("failed", THUMB_SENTENCE.notDrawn); }
            if (!drawn || typeof drawn !== "object") refuse("failed", THUMB_SENTENCE.notDrawn);
            if ("refused" in drawn!) refuse(drawn.refused === "busy" ? "unavailable" : "failed", drawn.refused === "busy" ? THUMB_SENTENCE.busy : drawn.refused === "timeout" ? THUMB_SENTENCE.tooLong : THUMB_SENTENCE.notDrawn);
            const d = drawn as { image: string; width: number; height: number };
            if (!isPictureImage(d.image, kind) || !isPictureSide(d.width, kind) || !isPictureSide(d.height, kind)) refuse("failed", THUMB_SENTENCE.notDrawn);
            return { ok: { image: d.image, width: d.width, height: d.height, source: { width: shown.width, height: shown.height, format: header!.format }, size, mtimeMs: hostMtimeMs(basis.mtimeNs) } };
        }));
    }

    /** A bounded preview of one file of a root, by token: at most `max` bytes of its start, or one sheet of a workbook,
     *  masked before it leaves.
     * @param max already clamped to [1, FILE_PREVIEW_MAX] by the handler
     * @param sheet which sheet of a workbook, from 0, its shape checked by the handler; for any other file it is refused
     */
    async preview(hash: string, token: string, path: string, max: number, sheet?: number): Promise<MountAnswer<FilePreview>> {
        const rec = this.find(hash, token);
        if (!rec) return { fail: "invalid", message: MOUNT_SENTENCE.unknown };
        if (throughGit(path)) return { fail: "forbidden", message: MOUNT_SENTENCE.protected };
        if (/\.xlsx$/i.test(path)) return this.workbook(rec, path, max, sheet);
        return this.answer<FilePreview>(rec, () => this.gate.run(async (): Promise<MountAnswer<FilePreview>> => {
            const at = await this.judged(rec, path, HOST_FETCH_CAP, () => PREVIEW_SENTENCE.tooLarge);
            if (sheet !== undefined) refuse("invalid", PREVIEW_SENTENCE.sheet);
            return this.start(rec, path, max, at);
        }));
    }

    /**
     * The preview of a file named `.xlsx`: its sheet when it starts as a zip and is within the workbook's bound, else what
     * any file answers. One runs at a time, the rest waiting in order, and one deadline from the ask covers the wait, the
     * host, the parse and the mask. Past it nothing more is read.
     */
    private async workbook(rec: Rec, path: string, max: number, sheet: number | undefined): Promise<MountAnswer<FilePreview>> {
        if (this.booksAdmitted > PREVIEW_QUEUE_MAX) return { fail: "unavailable", message: PREVIEW_SENTENCE.busy };
        this.booksAdmitted++;
        const deadline = Date.now() + PREVIEW_READ_TIMEOUT_MS, over = new AbortController(), { signal } = over;
        const late: Fail = { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
        const gone = new Promise<never>((_, reject) => signal.addEventListener("abort", () => reject(new Refuse(late)), { once: true }));
        gone.catch(() => { /* raced below */ });
        const timer = setTimeout(() => over.abort(), PREVIEW_READ_TIMEOUT_MS);
        // Every wait is raced, so a host that stalls gives back the places it held.
        const within = <T>(fn: () => Promise<T>): Promise<T> => Promise.race([signal.aborted ? gone : fn(), gone]);
        try {
            return await within(() => this.books.run(() => within(() => this.answer<FilePreview>(rec, () => this.gate.run(() => within(async (): Promise<MountAnswer<FilePreview>> => {
                const at = await this.judged(rec, path, HOST_FETCH_CAP, () => PREVIEW_SENTENCE.tooLarge);
                const { basis, size, mount } = at;
                const bytes = (offset: number, length: number) => this.read(rec, mount, path, basis, offset, length, HOST_FETCH_CAP, undefined, signal);
                const head = await bytes(0, Math.min(size, 4));
                if (!isZip(head)) {
                    if (sheet !== undefined) refuse("invalid", PREVIEW_SENTENCE.sheet);
                    return this.start(rec, path, max, at, signal);
                }
                if (size > XLSX_BOUNDS.file) return sheet !== undefined ? refuse("invalid", PREVIEW_SENTENCE.sheet) : { ok: { size, read: head.length, stopped: true } };
                // What the host refused a chunk with is kept here, so it is answered as any read's is: a changed file is judged again.
                let failed: { why: unknown } | undefined;
                const r = await this.deps.book({ session: rec.hash, size, sheet, deadline, signal, read: async (offset, length) => {
                    try {
                        const b = await bytes(offset, length);
                        return b.length === length ? b : refuse("unavailable", PREVIEW_SENTENCE.unavailable);
                    } catch (why) { failed ??= { why }; throw why; }
                } });
                if (failed) throw failed.why;
                if (!r) return late;
                if ("table" in r) return { ok: { size, read: size, stopped: false, table: r.table } };
                if (r.none === "unread") refuse("unsupported", PREVIEW_SENTENCE.sheetUnread);
                if (sheet !== undefined) refuse("invalid", PREVIEW_SENTENCE.sheet);
                return { ok: { size, read: size, stopped: false } };
            }))))));
        } catch { return late; } finally { clearTimeout(timer); over.abort(); this.booksAdmitted--; }
    }

    /** The start of a judged file as masked text, or its size alone when it is binary. */
    private async start(rec: Rec, path: string, max: number, { basis, size, mount }: { basis: HostBasis; size: number; mount: HostMount }, signal?: AbortSignal): Promise<MountAnswer<FilePreview>> {
        const want = Math.min(size, max);
        const bytes = await this.read(rec, mount, path, basis, 0, want, HOST_FETCH_CAP, undefined, signal);
        const read = bytes.length;
        const stopped = size > read;
        const kept = stopped ? dropPartialUtf8(bytes) : bytes;
        if (isBinary(kept)) return { ok: { size, read, stopped } };
        const text = await this.deps.mask(new TextDecoder().decode(kept));
        if (text === null) refuse("unavailable", PREVIEW_SENTENCE.unavailable);
        return { ok: { size, text: text!, read, stopped } };
    }

    /** Release a session's panel mounts: its last subscriber ended. */
    async release(hash: string): Promise<void> {
        this.listed.delete(hash);
        for (const rec of [...this.tokens.values()]) if (rec.hash === hash) this.drop(rec, true);
    }

    /** At the end of an `ml.sh` call: whether the session listed a root holding a directory the call acted in or a path
     *  it was given to write, so a `files-changed` with no `dirs` is due. A root whose token was dropped (the mount cap,
     *  a closed connection) is still on the person's screen, so it counts until the session's panel is released. */
    touches(hash: string, dirs: readonly string[], writePaths: readonly string[]): boolean {
        const under = (root: string, p: string) => p === root || p.startsWith(root.endsWith("/") ? root : `${root}/`);
        return [...(this.listed.get(hash) ?? [])].some((root) => [...dirs, ...writePaths].some((p) => under(root, p)));
    }

    // --- the parts ---

    /** The live record of a token for a session, with no host call; a token of a closed connection is dropped. */
    private find(hash: string, token: unknown): Rec | undefined {
        if (typeof token !== "string") return undefined;
        const rec = this.tokens.get(token);
        if (!rec || rec.hash !== hash) return undefined;
        if (rec.client.isClosed) { this.drop(rec, false); return undefined; }
        return rec;
    }

    /** Forget a token, its cursors and its place; unmount its folder when the connection is still there. */
    private drop(rec: Rec, unmount: boolean): void {
        if (this.tokens.get(rec.token) !== rec) return;
        this.tokens.delete(rec.token);
        const key = `${rec.hash}\0${rec.index}`;
        if (this.byRoot.get(key) === rec.token) this.byRoot.delete(key);
        for (const [id, c] of this.cursors) if (c.token === rec.token) this.cursors.delete(id);
        const m = rec.mount;
        rec.mount = undefined;
        if (unmount && m && !rec.client.isClosed) void this.deps.hold(() => rec.client.unmount(this.deps.stamp(rec.hash), m.id)).catch(() => {});
    }

    /** A new cursor for the next page, the oldest forgotten past the cap. */
    private cursor(c: { hash: string; token: string; path: string; offset: number }): string {
        const id = mint();
        this.cursors.set(id, c);
        while (this.cursors.size > MOUNT_CURSORS_MAX) this.cursors.delete(this.cursors.keys().next().value!);
        return id;
    }

    /** The token's host mount, made read-only on first use, the least recently listed one released past the cap. */
    private async ensureMount(rec: Rec): Promise<HostMount> {
        if (rec.mount) return rec.mount;
        if (rec.mounting) return rec.mounting;
        rec.mounting = (async () => {
            const held = () => [...this.tokens.values()].filter((r) => r.client === rec.client && r.mount);
            for (let live = held(); live.length >= PANEL_MOUNTS_MAX; live = held()) {
                const oldest = live.reduce((a, b) => (b.lastListed < a.lastListed ? b : a));
                this.drop(oldest, true);
            }
            const m = await this.deps.hold(() => rec.client.mount({ session: this.deps.stamp(rec.hash), path: rec.root, mode: "ro" }));
            if (!m || typeof m.id !== "string" || typeof m.path !== "string") refuse("unavailable", MOUNT_SENTENCE.unavailable);
            if (this.tokens.get(rec.token) !== rec) {
                // Dropped while mounting: give the mount back.
                void this.deps.hold(() => rec.client.unmount(this.deps.stamp(rec.hash), m.id)).catch(() => {});
                refuse("invalid", MOUNT_SENTENCE.unknown);
            }
            rec.mount = m;
            return m;
        })().finally(() => { rec.mounting = undefined; });
        return rec.mounting;
    }

    /**
     * Mount, check the hide rules at request time, then `stat`: a plain file, not secret, not protected, with a basis,
     * at most `cap` bytes. Nothing is read.
     */
    private async judged(rec: Rec, path: string, cap: number, tooLarge: (size: number) => string): Promise<{ st: HostMountFacts; basis: HostBasis; size: number; mount: HostMount }> {
        const mount = await this.ensureMount(rec);
        const entries = await this.deps.hideEntries(rec.hash);
        if (!entries) refuse("forbidden", THUMB_SENTENCE.hidden);
        if (mountHideVerdict(`${mount.path}/${path}`, mount.path, entries!)) refuse("forbidden", THUMB_SENTENCE.hidden);
        const st = await this.deps.hold(() => rec.client.stat(this.deps.stamp(rec.hash), mount.id, path));
        if (!st || !st.exists) refuse("not-found", THUMB_SENTENCE.noSuchFile);
        if (st.kind !== "file") refuse("invalid", THUMB_SENTENCE.notAFile);
        if (st.secret) refuse("forbidden", THUMB_SENTENCE.hidden);
        if (st.protected) refuse("forbidden", MOUNT_SENTENCE.protected);
        const basis = st.basis;
        if (!basis || !Number.isFinite(basis.size) || basis.size < 0) refuse("unavailable", PREVIEW_SENTENCE.unavailable);
        if (basis!.size > cap) refuse("invalid", tooLarge(basis!.size));
        return { st, basis: basis!, size: basis!.size, mount };
    }

    /** `length` bytes from `offset` in host chunks, each within the basis judged; fewer when the file ended early.
     *  Once `signal` aborts nothing more is fetched. */
    private async read(rec: Rec, mount: HostMount, path: string, basis: HostBasis, offset: number, length: number, cap: number, into?: Uint8Array, signal?: AbortSignal): Promise<Uint8Array> {
        const out = into ?? new Uint8Array(length);
        let got = 0;
        while (got < length) {
            signal?.throwIfAborted();
            const want = Math.min(READ_CHUNK, length - got);
            const r = await this.deps.hold(() => rec.client.fetch({ session: this.deps.stamp(rec.hash), mount: mount.id, path, basis, offset: offset + got, length: want, cap }));
            const chunk = bytesOf(r.data);
            if (chunk.length === 0) break;
            out.set(chunk.subarray(0, Math.min(chunk.length, want)), got);
            got += Math.min(chunk.length, want);
            if (r.eof) break;
        }
        return out.subarray(0, got);
    }

    /**
     * Run one read of a token, mapping a host error to a fixed sentence: a gone mount drops the token, a changed file
     * gets one fresh judgment and one retry. No byte, path or host message reaches the answer.
     */
    private async answer<T>(rec: Rec, fn: () => Promise<MountAnswer<T>>): Promise<MountAnswer<T>> {
        for (let attempt = 0; ; attempt++) {
            try { return await fn(); }
            catch (e) {
                if (e instanceof Refuse) return e.answer;
                const code = codeOf(e);
                if (code === "ChangedSinceJudged" && attempt === 0) continue;
                if (code === "UnknownMount" || code === "MountReplaced") { this.drop(rec, false); return { fail: "invalid", message: MOUNT_SENTENCE.unknown }; }
                if (rec.client.isClosed) { this.drop(rec, false); return { fail: "unavailable", message: MOUNT_SENTENCE.notConnected }; }
                if (code === "IsSymlink" || code === "IsDirectory") return { fail: "invalid", message: THUMB_SENTENCE.notAFile };
                if (code === "NotADirectory") return { fail: "invalid", message: MOUNT_SENTENCE.notAFolder };
                if (code === "NotFound") return { fail: "not-found", message: THUMB_SENTENCE.noSuchFile };
                if (code === "Protected") return { fail: "forbidden", message: MOUNT_SENTENCE.protected };
                if (code === "Busy") return { fail: "unavailable", message: MOUNT_SENTENCE.busy };
                return { fail: "unavailable", message: MOUNT_SENTENCE.unavailable };
            }
        }
    }
}

/**
 * Bytes cut at a bound with an incomplete trailing UTF-8 sequence dropped, so the text never ends in a broken
 * character. A trailing run that is not a sequence's start is left as it is.
 * @param b the bytes read
 */
export function dropPartialUtf8(b: Uint8Array): Uint8Array {
    let i = b.length - 1;
    let cont = 0;
    while (i >= 0 && cont < 3 && (b[i] & 0xc0) === 0x80) { i--; cont++; }
    if (i < 0) return b;
    const lead = b[i];
    const need = lead >= 0xf0 && lead < 0xf8 ? 4 : lead >= 0xe0 ? 3 : lead >= 0xc0 ? 2 : 1;
    return need > 1 && cont + 1 < need ? b.subarray(0, i) : b;
}
