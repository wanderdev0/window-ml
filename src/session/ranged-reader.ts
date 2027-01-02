// ranged-reader.ts — the ONE ranged reader under `/files` (FILE_ATTACHMENTS.md, "`/files/` read by range, and
// `ml.fs`", slice 1): a session's files read by range through channels, nothing loaded whole, for every front end.

import { attachedOpRefusal, isAttachedFilePath } from "./files-manage";
import { maskName, maskOverlap, type SecretForm } from "../secret-mask";
import { applySplice, fakeOverlap, fakeSecretBytes, findSlots, resolveSlots, type FakedForm } from "../secret-fake";
import { holdsShownMarker } from "../secret-scrub";
import { FILES_CHUNK, type DirPage, type FileStat, type FilesChannel, type FsError, type FsSpace, type Txn, type WriteFlags, quotedPath } from "../python/files-reader";
import { AgentFilesError, BEFORE_CELL_MAX, BEFORE_FILE_MAX, type AgentOp, type CellSide, type CellTouched, type LostWrite } from "./agent-files";
import { cellEdits, type EditInput, type EditSide } from "./cell-edits";
import { holdsRefusedChar, NEW_NAME_SENTENCE } from "./new-name";
import { deletedSaid } from "../pointers/file-pointer";
import { ATTACHMENTS_MAX, type SessionAttachments } from "./session-host";
import { fsError, VNode, AgentStore, FilesSource, Volume, filesVolume } from "./files-volume";
import { Writer, absolute, TxnState, pendingDir, noSpace, overwrite, zeros, isBrowserFull, browserFull } from "./files-txn";

/** Whether a path of a session's files is hidden (POLICIES.md, "Hiding files", ruling 34): asked at every open and
 *  every read, so a mark made mid-session stops reads through a descriptor already open. A rule that rejects hides the
 *  path: a list that cannot be read never lets a read past it. */
export type HideRule = (session: string, path: string) => boolean | Promise<boolean>;

/** The hide rule as one session's list stands now, for the store's commit: a SYNCHRONOUS predicate over volume paths
 *  (`agent/d/x.txt`), since the store asks it inside an IndexedDB transaction (agent-files.ts `HidePredicate`). Taken
 *  at the commit's recheck; one that rejects hides every node. */
export type HideSnapshot = (session: string) => Promise<(path: string) => boolean>;

/** Which rule hides a path, and whether removing it is the way out: asked only for a hidden entry of a listing with
 *  `detail` (files-hide-rule.ts). */
export type HideWhy = (session: string, path: string) => Promise<{ by?: string; unhide: "remove" | "show" }>;

/** The volumes a channel may be opened on: `files` now; `history` (SESSION_HISTORY_STORE.md §6b) once it has one. */
export type VolumeName = "files";

/** Where a run writes and Python's working directory (ruling 86). */
export const FILES_HOME = "/files/agent";

/** The most entries one directory page holds, whatever the caller asks: a page must fit one sealed hub message. */
export const DIR_PAGE_MAX = 500;

/** The cursor's prefix: a page's `next` is this, then the last entry it listed as its ordinal among the entries
 *  sharing its shown name, `:`, and that shown name. Never a stored name (FILE_ATTACHMENTS.md, "Names under `/files`"). */
const CURSOR = "c:";

/** A cursor's ordinal and shown name. */
const CURSOR_SHAPE = /^c:(\d{1,6}):([\s\S]*)$/;


/** Whether a value is an error this module made, so a source's own error is never passed through. */
function isFsError(e: unknown): e is FsError {
    return !!e && typeof e === "object" && typeof (e as FsError).code === "string" && typeof (e as FsError).syscall === "string" && !(e instanceof Error);
}

/**
 * A session-relative path as the reader accepts it: `""` for the root, else segments joined by `/`, none empty, `.`
 * or `..`, no leading or trailing slash. Anything else is ENOENT, as a path that names no file is: the front end
 * canonicalises, and the reader never resolves a path on a caller's behalf.
 * @param p the path
 * @param syscall the call, for the error
 */
function canonical(p: unknown, syscall: string): string {
    if (typeof p !== "string" || p.startsWith("/") || p.endsWith("/") || p.includes("\0")) throw fsError("ENOENT", syscall, typeof p === "string" ? p : undefined);
    if (p === "") return p;
    for (const seg of p.split("/")) if (seg === "" || seg === "." || seg === "..") throw fsError("ENOENT", syscall, p);
    return p;
}

/** An open read descriptor: the session it was opened under, the path, and the version it pinned. */
interface ReadFd {
    session: string;
    /** The stored path, which the hide rule is asked about. */
    path: string;
    /** The path as the caller wrote it, the only one an error names. */
    given: string;
    node: VNode;
    blob: Blob;
}

/** What the reader needs: its source, the hide rule, a clock, and for the write side the store of run-made files with
 *  the hide rule's snapshot, the quota and where a discarded write is reported. With no `agent` store every write
 *  answers EROFS. */
export type RangedReaderDeps = RangedReaderBaseDeps & (
    /** the store of run-made files (agent-files.ts) and the hide rule's snapshot its commits are checked against: one
     *  never without the other */
    | { agent: AgentStore; hiddenAt: HideSnapshot }
    | { agent?: undefined; hiddenAt?: undefined }
);

/** What every reader takes, store or none. */
export interface RangedReaderBaseDeps {
    source: FilesSource;
    hidden?: HideRule;
    /** the deciding rule of a hidden entry, for a listing with `detail`; absent, such an entry carries neither field */
    hiddenWhy?: HideWhy;
    now?: () => number;
    /** The most bytes a session's run-made files may take (the `filesQuotaMB` setting), asked at each `openWrite`. */
    quotaBytes?: (session: string) => Promise<number>;
    /** The browser's estimate of the storage it has left, in bytes (`navigator.storage.estimate`), or null where it gives
     *  none: what `statfs` caps the quota left with. Absent, `statfs` reports the quota alone. */
    storageFree?: () => Promise<number | null>;
    /** Delete one attached file for the run whose session this is, as its policies or the person allow (sw-files-manage.ts
     *  `deleteAttachedForRun`, which judges it). Absent, every change under `attached/` is a plain EROFS. */
    runDelete?: (session: string, path: string, call: { deleted: number; caller?: string }) => Promise<{ ok: unknown } | { fail: string; message: string }>;
    /** A file whose pending part was discarded because its channel went with the file not committed. */
    onLost?: (rec: LostWrite) => void;
    /** A commit whose content carried a session's fakes or markers: what was restored, per name, and how many stayed
     *  literal; `refused` when P changed under the splice twice and nothing landed. Counts only, never a byte. */
    onSplice?: (rec: SpliceRecord) => void;
}

/** What one write's splice did (SECRET_HANDLES.md, rulings 100 and 101), for the run log. */
export interface SpliceRecord { session: string; path: string; restored: Record<string, number>; literal: number; refused?: "changed" }

/** The channel of one person's delete, rename or move: a channel on `files`, and the delete of a whole tree. */
export type PersonChannel = FilesChannel & {
    /** Remove what is at `path` under `agent/`, hidden files included, all of it or none; how much went, and what it was. */
    removeTree(path: string): Promise<{ files: number; folders: number; hidden: number; kind: "file" | "dir" }>;
};

/**
 * The ranged reader: one per offscreen document, handing out a channel per front end connection. Every descriptor and
 * transaction belongs to the channel that made it and the session it was made under; the channel's end closes them.
 * Bytes are read by range from stored Blobs into the caller's buffer, never a whole file and never a buffer per chunk.
 * Writes land under `agent/` only, in the store of run-made files, each transaction at its commit; with no store, or
 * anywhere else, a write answers EROFS. The one change under `attached/` is the delete of a file, as a policy or the person allows, which is
 * done at its call and by the worker, never at a commit.
 */
export class RangedReader {
    private readonly volumes: Record<VolumeName, Volume>;
    private readonly hidden: HideRule;
    private readonly source: FilesSource;
    /** Descriptor and transaction numbers, shared by every channel, so a number from one channel is never valid in another. */
    private nextId = 3; // state: plumbing

    constructor(deps: RangedReaderDeps) {
        const startedMs = (deps.now ?? Date.now)();
        this.volumes = { files: filesVolume(deps.source, startedMs, deps.agent) };
        if (deps.agent && typeof deps.hiddenAt !== "function") throw new TypeError("RangedReader: a reader given a store needs `hiddenAt`, the hide rule's snapshot for the store's commit");
        this.hidden = deps.hidden ?? (() => false);
        this.source = deps.source;
        this.deps = deps;
    }

    private readonly deps: RangedReaderDeps;
    /** Every open writer, by session, across channels: what the quota adds to the stored files. */
    private readonly writers = new Map<string, Set<Writer>>(); // state: plumbing — pending parts, gone with their channel
    /**
     * Each session's stored total: read at each `openWrite`, and again after each commit succeeds. A commit's own quota
     * check uses the figure already here; what another channel committed since is caught by the store's `maxBytes`.
     */
    private readonly stored = new Map<string, number>(); // state: cache — re-read from agent-files at every open and after every commit

    /** A random salt for {@link tie}, drawn once per reader. */
    private readonly salt = crypto.getRandomValues(new Uint32Array(1))[0]; // state: fixed — one per reader life

    /**
     * The last tie-break between entries sharing a shown name and a birth time: a salted hash of the stored name, which
     * orders them the same way through a reader's life and says nothing of how their names compare.
     * @param raw the stored name
     */
    tie(raw: string): number {
        let h = this.salt ^ 0x811c9dc5;
        for (let i = 0; i < raw.length; i++) h = Math.imul(h ^ raw.charCodeAt(i), 0x01000193);
        return h >>> 0;
    }

    /** Whether `w` growing to `size` keeps its session within its quota, with every other pending part counted. */
    private fits(w: Writer, size: number): boolean {
        let total = this.stored.get(w.session) ?? 0;
        for (const o of this.writers.get(w.session) ?? []) total += (o === w ? size : o.data.size) - o.was;
        return total <= w.quota;
    }

    /**
     * The space `s`'s files have now (FILE_ATTACHMENTS.md, "Space and mounts"): the quota, what is stored with every open
     * file's pending part counted (as {@link fits} counts it, so two writes in flight are never told the same room), and
     * the browser's estimate. The stored figure is read fresh, and kept for the quota's next check. A reader with no
     * quota (built without one: only in tests) answers ENOSYS, never a made-up figure.
     * @param s the session
     * @param given the path asked about, for the error
     */
    async space(s: string, given: string): Promise<FsSpace> {
        const q = await (this.deps.quotaBytes ?? (async () => Infinity))(s);
        if (!Number.isFinite(q)) throw fsError("ENOSYS", "statfs", given, `ENOSYS: the space for ${quotedPath(absolute(given))} cannot be read here: no quota applies to this session's files.`);
        let used = this.deps.agent ? await this.deps.agent.usage(s) : 0;
        if (this.deps.agent) this.stored.set(s, used);
        for (const o of this.writers.get(s) ?? []) used += o.data.size - o.was;
        const free = this.deps.storageFree ? await this.deps.storageFree().catch(() => null) : null;
        return { quota: q, used: Math.max(0, used), browserFree: typeof free === "number" && Number.isFinite(free) ? Math.max(0, free) : null };
    }

    /**
     * A channel on a volume, with no session until the offscreen document sets one.
     * @param volume which tree it reads
     * @param opts `formsOnce`: the secrets' forms are asked once per session for the channel's life, not at each call; for
     *  a channel that answers one request and is disposed (a `files.list` page), never one code holds. `onMasked`: called
     *  after a read whose range the mask changed, for the person's Download (files-read-serve.ts); never for a channel
     *  code or a model reads through, which must not learn that a value is masked
     */
    openChannel(volume: VolumeName, opts: { formsOnce?: boolean; onMasked?: () => void } = {}): FilesChannel {
        const vol = this.volumes[volume];
        if (!vol) throw new Error(`no volume ${String(volume)}`);
        return this.channel(vol, opts.formsOnce === true, undefined, opts.onMasked);
    }

    /**
     * A channel on the session's files for the PERSON's own delete, rename or move (files-manage-serve.ts), one request
     * and disposed. The one channel with `removeTree`; code never holds one.
     */
    openPersonChannel(): PersonChannel {
        let remove: PersonChannel["removeTree"] | undefined;
        const ch = this.channel(this.volumes.files, true, (r) => { remove = r; });
        return Object.assign(ch, { removeTree: remove! });
    }

    /**
     * The attached files a session holds and those deleted from it, for a client to mark a deleted one's place in the
     * conversation (`FilesListing.attachments`). Nothing when none was deleted.
     * @param s the session
     * @param detail for this browser's own pages: stored names, and the hidden files too. Without it a name is the shown
     *  one and a file a rule hides is in neither list; a rule that cannot be read hides.
     * @returns both lists, newest {@link ATTACHMENTS_MAX} of each, or undefined
     */
    async attachments(s: string, detail: boolean): Promise<SessionAttachments | undefined> {
        const gone = (await this.source.deleted?.(s)) ?? [];
        if (!gone.length) return undefined;
        const held = (await this.source.attached(s)).map((f) => ({ id: f.handle, name: f.name, size: f.bytes, turn: f.turn ?? 0 }));
        let partial = false;
        const forms = detail ? [] : await this.source.secretForms(s);
        const said = async <T extends { id: string; name: string }>(files: readonly T[], newest: (f: T) => number): Promise<T[]> => {
            const out: T[] = [];
            for (const f of [...files].sort((a, b) => newest(b) - newest(a))) {
                if (out.length === ATTACHMENTS_MAX) { partial = true; break; }
                if (!detail) {
                    let hidden = true;
                    try { hidden = await this.hidden(s, `attached/${f.id}`) || await this.hidden(s, `attached/${f.id}/${f.name}`); } catch { /* hidden */ }
                    if (hidden) { partial = true; continue; }
                }
                out.push(detail ? f : { ...f, name: maskName(f.name, forms) });
            }
            return out;
        };
        const lists = { held: await said(held, (f) => f.turn), deleted: await said(gone.map((d) => ({ id: d.id, name: d.name, size: d.size, turn: d.turn, at: d.at, by: d.by === "run" ? "run" as const : "person" as const })), (d) => d.at) };
        return lists.deleted.length ? { ...lists, ...(partial ? { partial: true as const } : {}) } : undefined;
    }

    /** {@link openChannel}'s channel, over a resolved volume. */
    private channel(vol: Volume, formsOnce: boolean, person?: (removeTree: PersonChannel["removeTree"]) => void, onMasked?: () => void): FilesChannel {
        const reader = this;
        let session: string | null = null;
        let disposed = false;
        let formsKept: { s: string; forms: readonly FakedForm[] } | undefined; // state: cache — formsOnce's answer, for the channel's one request
        const fds = new Map<number, ReadFd>(); // state: plumbing — the channel's open descriptors, closed at its end
        const txns = new Map<Txn, string>(); // state: plumbing — the channel's open transactions, by session
        const cells = new Map<string, string>(); // state: plumbing — the channel's open edit scopes, by the session each opened under; their rows dropped at its end
        /** Drop every open scope's rows: the channel ended, or its session changed. */
        const dropCells = (): void => {
            for (const [scope, s] of cells) void agent?.cellDrop(s, scope).catch(() => { /* the next document's start drops them */ });
            cells.clear();
        };

        /** The session, or EBADF when there is none or the channel has ended. */
        const live = (syscall: string): string => {
            if (disposed || session === null) throw fsError("EBADF", syscall, undefined, "no session");
            return session;
        };
        /** Run `fn` for the current session; every rejection is an {@link FsError}, never a source's error. */
        const call = async <T>(syscall: string, fn: (s: string) => Promise<T> | T): Promise<T> => {
            const s = live(syscall);
            try { return await fn(s); } catch (e) { throw isFsError(e) ? e : fsError("EIO", syscall, undefined, `EIO: ${syscall}: the file's bytes could not be read`); }
        };
        const fdOf = (s: string, fd: number, syscall: string): ReadFd => {
            const f = fds.get(fd);
            if (!f || f.session !== s) throw fsError("EBADF", syscall, undefined, `bad descriptor ${fd}`);
            return f;
        };
        const txnOf = (s: string, t: unknown, syscall: string): Txn => {
            if (typeof t !== "number" || txns.get(t) !== s) throw fsError("EBADF", syscall, undefined, `bad transaction ${String(t)}`);
            return t;
        };
        /** Resolve a stored path, translating a pass-through-a-file into this call's ENOTDIR. */
        const resolve = async (s: string, p: string, syscall: string): Promise<VNode | null> => {
            try { return await vol.node(s, p); } catch (e) { if (isFsError(e) && e.code === "ENOTDIR") throw fsError("ENOTDIR", syscall, p); throw e; }
        };
        /**
         * A path as a caller writes it, resolved to the stored path (FILE_ATTACHMENTS.md, "Names under `/files`"): each
         * segment is the child stored under exactly that name when there is one, else the one child whose SHOWN name
         * ({@link maskName}) it is; two or more is EACCES, naming the path as written and how many. A segment matching
         * nothing is kept as written, so a create makes it. Every error names `p`, never a stored name. The forms are
         * asked only when an exact match misses.
         * @returns the stored path, and its node or null
         */
        const lookup = async (s: string, p: string, syscall: string): Promise<{ path: string; node: VNode | null }> => {
            const direct = await resolve(s, p, syscall).catch((e) => { if (isFsError(e)) throw fsError(e.code, syscall, p); throw e; });
            if (direct || p === "") return { path: p, node: direct };
            const segs = p.split("/");
            let forms: readonly SecretForm[] | undefined;
            let at = "";
            let node: VNode | null = await resolve(s, "", syscall);
            for (const [i, seg] of segs.entries()) {
                if (!node) return { path: [at, ...segs.slice(i)].filter(Boolean).join("/"), node: null };
                if (node.kind !== "dir") throw fsError("ENOTDIR", syscall, p);
                const names = await node.children!();
                let name = seg;
                if (!names.includes(seg)) {
                    forms ??= await formsNow(s);
                    const hits = names.filter((n) => maskName(n, forms!) === seg);
                    if (hits.length > 1) throw { ...fsError("EACCES", syscall, p, `EACCES: ${quotedPath(p)} is ambiguous, ${hits.length} files`), why: "shared" } satisfies FsError;
                    if (hits.length === 1) name = hits[0];
                }
                at = at ? `${at}/${name}` : name;
                node = await resolve(s, at, syscall).catch((e) => { if (isFsError(e)) throw fsError(e.code, syscall, p); throw e; });
            }
            return { path: at, node };
        };
        /** The rule's answer for one path, hidden when the rule throws or rejects. */
        const isHidden = async (s: string, p: string): Promise<boolean> => { try { return await reader.hidden(s, p); } catch { return true; } };
        /**
         * A read's ENOENT. A path that named an attached file the person deleted (its folder, or the file under its
         * stored or its shown name) says so, with the name as shown; every other path is Node's plain ENOENT, a path a
         * hiding rule covers included, so no answer tells that a hidden file was deleted.
         * @param p the path as written, which names nothing now
         */
        const missing = async (s: string, p: string, syscall: string): Promise<FsError> => {
            const plain = fsError("ENOENT", syscall, p);
            const [top, id, name, ...rest] = p.split("/");
            if (vol !== reader.volumes.files || top !== "attached" || !id || rest.length || !reader.source.deleted) return plain;
            try {
                const d = (await reader.source.deleted(s)).find((x) => x.id === id);
                if (!d) return plain;
                const shown = maskName(d.name, await formsNow(s));
                if (name !== undefined && name !== d.name && name !== shown) return plain;
                if (await isHidden(s, `attached/${id}`) || await isHidden(s, `attached/${id}/${d.name}`)) return plain;
                return { ...plain, message: deletedSaid(d, shown), why: "deleted" };
            } catch { return plain; }
        };
        /** The secrets' forms now, asked at each call that shows or matches a name (once a session on a `formsOnce`
         *  channel); malformed is a failed call, and is not kept. */
        const formsNow = async (s: string): Promise<readonly FakedForm[]> => {
            if (formsKept?.s === s) return formsKept.forms;
            const forms = await reader.source.secretForms(s);
            if (!Array.isArray(forms) || forms.some((x) => !x || typeof x.find !== "string")) throw new Error("malformed forms");
            if (formsOnce) formsKept = { s, forms };
            return forms;
        };
        /** Tell the splice's watcher; a report must not fail a commit that landed. */
        const report = (r: SpliceRecord): void => { try { reader.deps.onSplice?.(r); } catch { /* the commit stands */ } };
        /** A stored file's bytes and version, or null where the path holds no file. */
        const storedFile = async (s: string, path: string): Promise<{ bytes: Uint8Array; version: string } | null> => {
            const n = await agent!.node(s, path);
            if (n?.kind !== "file" || !n.blob) return null;
            return { bytes: new Uint8Array(await (await agent!.blob(n.blob)).arrayBuffer()), version: n.version! };
        };
        /**
         * A transaction's items as the store's ops, each content with a session's fakes or markers spliced against the
         * stored file it replaces, and pinned to that file's version. A rename of a file onto a stored file whose
         * bytes it can restore is a put of the spliced content and an unlink of the source (D6).
         */
        const spliced = async (s: string, items: readonly (Writer | AgentOp)[], shownPath: (stored: string) => string): Promise<{ ops: AgentOp[]; records: SpliceRecord[] }> => {
            const ops: AgentOp[] = [];
            const records: SpliceRecord[] = [];
            let forms: readonly FakedForm[] | undefined;
            const splice = async (path: string, data: Blob | Uint8Array): Promise<{ data: Blob; ifVersion: string | null; record: SpliceRecord; restored: boolean } | null> => {
                forms ??= await formsNow(s);
                const bytes = data instanceof Uint8Array ? data : new Uint8Array(await data.arrayBuffer());
                const slots = findSlots(bytes, forms);
                if (!slots.length) return null;
                const cur = await storedFile(s, path);
                const r = resolveSlots(slots, cur?.bytes ?? null, forms);
                const out = r.parts.length ? applySplice(bytes, cur!.bytes, r.parts) : bytes;
                const record = { session: s, path: shownPath(`agent/${path}`), restored: Object.fromEntries(r.restored), literal: r.literal };
                return { data: new Blob([out as Uint8Array<ArrayBuffer>]), ifVersion: cur?.version ?? null, record, restored: r.parts.length > 0 };
            };
            for (const i of items) {
                if ("sealed" in i) {
                    const path = rel(i.path);
                    // A copy from agent/ names its stored source, which the store asks its hide predicate of too; one
                    // from attached/ is the reader's alone, as nothing of attached/ is in the store.
                    if (i.copyOf) { ops.push({ op: "put", path, data: i.data, ...(i.copyOf.path.startsWith("agent/") ? { copyOf: rel(i.copyOf.path) } : {}) }); continue; }
                    const done = await splice(path, i.data);
                    if (done) records.push(done.record);
                    ops.push(done ? { op: "put", path, data: done.data, ifVersion: done.ifVersion } : { op: "put", path, data: i.data });
                    continue;
                }
                // A rename restores only onto a file whose bytes it can put back; any other rename moves the node.
                // One that may not replace goes to the store as it is: a put there would skip the store's EEXIST.
                const src = i.op === "rename" && i.from !== i.to && !i.noReplace ? await storedFile(s, i.from) : null;
                const done = src && i.op === "rename" && (await agent!.node(s, i.to))?.kind === "file" ? await splice(i.to, src.bytes) : null;
                if (done?.restored && i.op === "rename") {
                    records.push(done.record);
                    ops.push({ op: "put", path: i.to, data: done.data, ifVersion: done.ifVersion }, { op: "unlink", path: i.from });
                } else ops.push(i);
            }
            return { ops, records };
        };
        const statOf = async (s: string, p: string, n: VNode): Promise<FileStat> =>
            ({ kind: n.kind, size: n.size, mtimeMs: n.mtimeMs, birthtimeMs: n.birthtimeMs, hidden: await isHidden(s, p), readonly: n.readonly });
        const hiddenRefusal = (syscall: string, p: string): FsError => ({ ...fsError("EACCES", syscall, p, `EACCES: ${quotedPath(p)} is hidden`), why: "hidden" });
        /**
         * Whether a rename of the stored folder `from` to `to` (relative to `agent/`) moves a hidden file: the store
         * moves the whole subtree, so each stored descendant is asked at the path it leaves and the one it lands on.
         * A hide entry that matched a file's path must not stop matching because its folder was renamed.
         */
        const movesHidden = async (s: string, from: string, to: string): Promise<boolean> => {
            for (let dirs = [from]; dirs.length;) {
                const next: string[] = [];
                for (const d of dirs) for (const c of await agent!.children(s, d)) {
                    if (await isHidden(s, `agent/${c.path}`) || await isHidden(s, `agent/${to}${c.path.slice(from.length)}`)) return true;
                    if (c.kind === "dir") next.push(c.path);
                }
                dirs = next;
            }
            return false;
        };
        const movedHiddenRefusal = (syscall: string, p: string): FsError => ({ ...fsError("EACCES", syscall, p, `EACCES: ${quotedPath(p)} holds a hidden file`), why: "hidden" });
        /**
         * The store's EACCES as the reader's own refusal: a path a call wrote is named as written and hidden; a node under
         * a folder a rename moves is named by that rename's source, as holding a hidden file.
         * @param items the transaction's changes
         * @param stored the refused path, relative to `agent/`
         * @param shownPath the commit's map from a stored path to the path as written
         */
        const storeRefusal = (items: readonly (Writer | AgentOp)[], stored: string, shownPath: (p: string) => string): FsError => {
            const shown = shownPath(`agent/${stored}`);
            if (shown !== "agent/…") return hiddenRefusal("commit", shown);
            const r = items.find((i): i is Extract<AgentOp, { op: "rename" }> => !("sealed" in i) && i.op === "rename" && (stored.startsWith(`${i.from}/`) || stored.startsWith(`${i.to}/`)));
            return r ? movedHiddenRefusal("commit", shownPath(`agent/${r.from}`)) : hiddenRefusal("commit", shown);
        };
        const wfds = new Map<number, Writer>(); // state: plumbing — the channel's write descriptors, discarded at its end
        const txs = new Map<Txn, TxnState>(); // state: plumbing — what each open transaction will commit
        const agent = reader.deps.agent;
        /**
         * A path a write may name: under `agent/`, with a store to keep it; else EROFS (the root, `attached/`). Resolved
         * as a read resolves it, so a shown name addresses its file. A path naming no file whose last segment holds a
         * marker a shown name can carry (`SHOWN_MARKERS`, static whether or not that secret is set, and any form's `put` at
         * the call), in any segment, is EACCES, reserved: it would make a second file under a shown name. Hidden is EACCES.
         * @returns the stored path, the path as written, and the node there or null
         */
        const writable = async (s: string, path: unknown, syscall: string): Promise<{ path: string; given: string; node: VNode | null }> => {
            const given = canonical(path, syscall);
            if (given.startsWith("attached/") && reader.deps.runDelete)
                throw { ...fsError("EROFS", syscall, given, attachedOpRefusal(syscall === "open" || syscall === "copyfile" ? "write" : syscall).message), why: "files-edit" } satisfies FsError;
            if (!agent || !given.startsWith("agent/")) throw fsError("EROFS", syscall, given, "read-only file system");
            const { path: p, node } = await lookup(s, given, syscall);
            if (!node) {
                // Every segment under agent/, not only the last: a folder with a marker (stored before it was one, or
                // restored) must not take a new name under it either. The static list, whether or not a secret is set
                // (no oracle), and any put the forms carry at this call besides, so a put added to the scrub before the
                // list still reserves (rule 8; ruling 131).
                const segs = given.split("/").slice(1);
                const puts = (await formsNow(s)).map((f) => f.put).filter((x): x is string => !!x);
                if (segs.some((g) => holdsShownMarker(g) || puts.some((q) => g.includes(q)))) throw { ...fsError("EACCES", syscall, given, `EACCES: ${quotedPath(given)} is reserved: it holds a marker a masked name is shown with`), why: "reserved" } satisfies FsError;
            }
            if (await isHidden(s, p)) throw hiddenRefusal(syscall, given);
            return { path: p, given, node };
        };
        let caller: string | undefined;   // state: plumbing — the code now calling on this channel, by the id the worker gave it
        let deletedAttached = 0;   // state: plumbing — how many attached files the call on this channel has deleted
        /** Delete the attached file at `given` for the channel's run, now: a call's removals under `attached/` are not one transaction. */
        const deleteAttached = async (s: string, given: string): Promise<void> => {
            const r = await reader.deps.runDelete!(s, given, { deleted: deletedAttached, ...(caller !== undefined ? { caller } : {}) });
            if (r && "ok" in r) { deletedAttached++; return; }
            if (r?.fail === "not-found") throw await missing(s, given, "unlink");
            if (r?.fail === "forbidden") throw { ...fsError("EROFS", "unlink", given, r.message), why: "files-edit" } satisfies FsError;
            throw fsError("EIO", "unlink", given);
        };
        /**
         * Refuse a path that would set a new name holding a character no new name may (new-name.ts): every segment that
         * is not stored yet is a new name, so an older folder with such a name still takes a clean one under it.
         * @param at what {@link writable} answered; a path something is stored at sets no name
         */
        const nameable = async <A extends { path: string; node: VNode | null }>(s: string, at: A, syscall: string): Promise<A> => {
            if (at.node || !holdsRefusedChar(at.path)) return at;
            const segs = at.path.split("/");
            for (const [i, seg] of segs.entries()) {
                if (!holdsRefusedChar(seg) || await resolve(s, segs.slice(0, i + 1).join("/"), syscall)) continue;
                throw { ...fsError("EINVAL", syscall, undefined, `EINVAL: ${NEW_NAME_SENTENCE}`), why: "name" } satisfies FsError;
            }
            return at;
        };
        const stateOf = (s: string, t: unknown, syscall: string): TxnState => {
            const id = txnOf(s, t, syscall);
            let st = txs.get(id);
            if (!st) txs.set(id, st = { session: s, items: [] });
            return st;
        };
        const writerOf = (s: string, wfd: unknown, syscall: string): Writer => {
            const w = typeof wfd === "number" ? wfds.get(wfd) : undefined;
            if (!w || w.session !== s || w.sealed) throw fsError("EBADF", syscall, undefined, `bad descriptor ${String(wfd)}`);
            return w;
        };
        const forget = (w: Writer) => { reader.writers.get(w.session)?.delete(w); };
        /** Drop a transaction's pending parts, the files still open and the ones sealed by their close alike; `lost`
         *  reports each file, as a channel's end does. */
        const discard = (id: Txn, lost: boolean) => {
            const st = txs.get(id);
            txs.delete(id);
            txns.delete(id);
            for (const [fd, w] of wfds) if (w.txn === id) wfds.delete(fd);
            for (const w of st?.items ?? []) {
                if (!("sealed" in w)) continue;
                forget(w);
                if (lost) { try { reader.deps.onLost?.({ session: w.session, path: w.given, at: (reader.deps.now ?? Date.now)(), reason: "channel-ended" }); } catch { /* a report must not stop the end */ } }
            }
            return st;
        };
        /** A change of names: checked as a write is, then kept for the commit, which checks it against what is stored. */
        const change = (syscall: string, t: unknown, op: (s: string) => Promise<AgentOp>) => call(syscall, async (s) => {
            txnOf(s, t, syscall);
            const o = await op(s);
            // The rule was asked meanwhile: the transaction, or the channel's session, may have gone.
            live(syscall);
            stateOf(s, t, syscall).items.push(o);
        });
        const rel = (p: string) => p.slice("agent/".length);
        /** Each queued change's stored paths and how its call wrote them, for the commit's errors. */
        const givenOf = new WeakMap<AgentOp, Array<[string, string]>>(); // state: plumbing — gone with the op
        const named = (op: AgentOp, ...ends: Array<{ path: string; given: string }>): AgentOp => { givenOf.set(op, ends.map((e) => [e.path, e.given])); return op; };
        /**
         * A file opened for writing in `txn` with `flags`, its pending part counted toward the quota from now: checked
         * as every write is, and a new file's folder must exist or be made by this transaction.
         */
        const writer = async (s: string, path: unknown, flags: WriteFlags, txn: unknown, syscall: string): Promise<Writer> => {
            const st = stateOf(s, txn, syscall);
            const { path: p, given, node: n } = await writable(s, path, syscall);
            if (!["w", "a", "r+", "x"].includes(flags)) throw fsError("EINVAL", syscall, given);
            if (n?.kind === "dir") throw fsError("EISDIR", syscall, given);
            if (n && flags === "x") throw fsError("EEXIST", syscall, given);
            if (!n) {
                if (flags === "r+") throw fsError("ENOENT", syscall, given);
                await nameable(s, { path: p, node: n }, syscall);
                // A folder this transaction made counts: its commit applies the mkdir before the file.
                const parent = p.slice(0, p.lastIndexOf("/"));
                const made = pendingDir(st.items, rel(parent));
                const up = made === undefined ? await resolve(s, parent, syscall).catch(() => null) : typeof made === "string" ? await resolve(s, `agent/${made}`, syscall).catch(() => null) : made ? { kind: "dir" } : null;
                if (!up) throw fsError("ENOENT", syscall, given);
                if (up.kind !== "dir") throw fsError("ENOTDIR", syscall, given);
            }
            const data = n && flags !== "w" ? await n.blob!() : new Blob([]);
            const quota = await (reader.deps.quotaBytes ?? (async () => Infinity))(s);
            reader.stored.set(s, await agent!.usage(s));
            live(syscall);
            if (session !== s || txs.get(txn as Txn) !== st) throw fsError("EBADF", syscall, undefined, "no session");
            const w: Writer = { session: s, txn: txn as Txn, path: p, given, data, was: n?.size ?? 0, quota, sealed: false };
            st.items.push(w);
            let set = reader.writers.get(s);
            if (!set) reader.writers.set(s, set = new Set());
            set.add(w);
            return w;
        };

        /**
         * The person's delete: a file, or a folder with everything under it, hidden files included, in one transaction of
         * the store. The tree is listed first; a commit that finds it changed since lands nothing, and is listed again once.
         */
        person?.((path) => call("rm", async (s) => {
            const given = canonical(path, "rm");
            if (!agent || !given.startsWith("agent/")) throw fsError("EROFS", "rm", given, "read-only file system");
            const once = async () => {
                const { path: p, node } = await lookup(s, given, "rm");
                if (!node) throw fsError("ENOENT", "rm", given);
                const gone = { files: 0, folders: 0, hidden: 0, kind: node.kind };
                const ops: AgentOp[] = [];
                const take = async (q: string, kind: "file" | "dir"): Promise<void> => {
                    if (kind === "dir") for (const c of await agent.children(s, q)) await take(c.path, c.kind);
                    else if (await isHidden(s, `agent/${q}`)) gone.hidden++;
                    gone[kind === "dir" ? "folders" : "files"]++;
                    ops.push({ op: kind === "dir" ? "rmdir" : "unlink", path: q });
                };
                await take(rel(p), node.kind);
                const seen = await reader.deps.hiddenAt!(s).catch(() => () => true);
                live("rm");
                if (session !== s) throw fsError("EBADF", "rm", undefined, "no session");
                const storeHidden = (p: string): boolean => seen(`agent/${p}`);
                await agent.commit(s, ops, { hidden: storeHidden, removeHidden: true });
                return gone;
            };
            const raced = (e: unknown) => e instanceof AgentFilesError;
            try {
                const gone = await once().catch((e) => { if (raced(e)) return once(); throw e; });
                const left = await agent.usage(s).catch(() => null);
                if (left !== null) reader.stored.set(s, left);
                return gone;
            } catch (e) { throw raced(e) ? fsError("EAGAIN", "rm", given) : e; }
        }));

        return {
            get home() { return session === null || disposed ? undefined : FILES_HOME; },
            setSession(hash) {
                if (disposed) return;
                const next = typeof hash === "string" && hash ? hash : null;
                // A session change closes what the channel had open, so a descriptor never comes back to life; a file
                // not committed is discarded and reported, as at the channel's end.
                if (next !== session) { for (const id of [...txs.keys()]) discard(id, true); fds.clear(); txns.clear(); dropCells(); }
                if (next !== session) deletedAttached = 0;
                session = next;
            },
            stat: (path, opts) => call("stat", async (s) => {
                if (opts?.txn != null) txnOf(s, opts.txn, "stat");
                const p = canonical(path, "stat");
                const { path: q, node: n } = await lookup(s, p, "stat");
                if (!n) throw await missing(s, p, "stat");
                return await statOf(s, q, n);
            }),
            opendir: (path, opts) => call("opendir", async (s): Promise<DirPage> => {
                if (opts?.txn != null) txnOf(s, opts.txn, "opendir");
                const p = canonical(path, "opendir");
                const { path: dirPath, node: n } = await lookup(s, p, "opendir");
                if (!n) throw await missing(s, p, "opendir");
                if (n.kind !== "dir") throw fsError("ENOTDIR", "opendir", p);
                if (!Number.isInteger(opts?.limit) || opts.limit < 1) throw fsError("EINVAL", "opendir", p);
                let after: { ord: number; shown: string } | undefined;
                if (opts.cursor !== undefined) {
                    const m = typeof opts.cursor === "string" ? CURSOR_SHAPE.exec(opts.cursor) : null;
                    if (!m) throw fsError("EINVAL", "opendir", p);
                    after = { ord: Number(m[1]), shown: m[2] };
                }
                // Every name is listed as shown, sorted by what is shown: a stored name never decides an order, so a
                // cell cannot read a secret from where its own files sort beside it. Entries sharing a shown name are
                // all listed, in the order they were made (then a salted hash, never the name), and paged by ordinal.
                const forms = await formsNow(s);
                const stored = await n.children!();
                const kids: Array<{ raw: string; shown: string; node: VNode | null; ord: number }> = [];
                for (const raw of stored) kids.push({ raw, shown: maskName(raw, forms), node: null, ord: 0 });
                const groups = new Map<string, typeof kids>();
                for (const k of kids) { const g = groups.get(k.shown); if (g) g.push(k); else groups.set(k.shown, [k]); }
                for (const g of groups.values()) {
                    if (g.length < 2) continue;
                    for (const k of g) k.node = await resolve(s, dirPath === "" ? k.raw : `${dirPath}/${k.raw}`, "opendir");
                    g.sort((a, b) => (a.node?.birthtimeMs ?? 0) - (b.node?.birthtimeMs ?? 0) || reader.tie(a.raw) - reader.tie(b.raw));
                    g.forEach((k, i) => { k.ord = i; });
                }
                let order = kids.sort((a, b) => (a.shown < b.shown ? -1 : a.shown > b.shown ? 1 : a.ord - b.ord));
                if (after) order = order.filter((k) => k.shown > after!.shown || (k.shown === after!.shown && k.ord > after!.ord));
                const page = order.slice(0, Math.min(opts.limit, DIR_PAGE_MAX));
                const entries: DirPage["entries"] = [];
                for (const k of page) {
                    const q = dirPath === "" ? k.raw : `${dirPath}/${k.raw}`;
                    const c = k.node ?? await resolve(s, q, "opendir");
                    if (!c) continue;
                    const st = await statOf(s, q, c);
                    if (!opts.detail) { entries.push({ name: k.shown, ...st }); continue; }
                    // The person's own browser: the stored name, and which rule hides it (a rule failing to say leaves both out).
                    const why = st.hidden && reader.deps.hiddenWhy ? await reader.deps.hiddenWhy(s, q).catch(() => null) : null;
                    entries.push({ name: k.shown, ...st, ...(k.raw !== k.shown ? { realName: k.raw } : {}),
                        ...(why?.by !== undefined ? { hiddenBy: why.by, unhide: why.unhide } : {}) });
                }
                const last = page[page.length - 1];
                return { entries, ...(order.length > page.length ? { next: `${CURSOR}${last.ord}:${last.shown}` } : {}) };
            }),
            open: (path, opts) => call("open", async (s) => {
                if (opts?.txn != null) txnOf(s, opts.txn, "open");
                const p = canonical(path, "open");
                const { path: q, node: n } = await lookup(s, p, "open");
                if (!n) throw await missing(s, p, "open");
                if (n.kind === "dir") throw fsError("EISDIR", "open", p);
                if (await isHidden(s, q)) throw hiddenRefusal("open", p);
                const blob = await n.blob!();
                // The channel may have ended, or its session changed, while the Blob was found.
                live("open");
                if (session !== s) throw fsError("EBADF", "open", undefined, "no session");
                const fd = reader.nextId++;
                fds.set(fd, { session: s, path: q, given: p, node: n, blob });
                return { fd, size: n.size, version: n.version! };
            }),
            read: (fd, position, length, dest) => call("read", async (s) => {
                const w = wfds.get(fd);
                const f: { path: string; given: string; blob: Blob } = w && w.session === s ? { path: w.path, given: w.given, get blob() { return w.data; } } : fdOf(s, fd, "read");
                if (!Number.isInteger(position) || position < 0 || !Number.isInteger(length) || length < 0 || length > FILES_CHUNK || !(dest instanceof Uint8Array)) throw fsError("EINVAL", "read");
                if (await isHidden(s, f.path)) throw hiddenRefusal("read", f.given);
                const n = Math.min(length, f.blob.size - position, dest.length);
                if (n <= 0) return 0;
                // The scrub inside the mount's read (FILE_ATTACHMENTS.md, "Python's view: two mounts"): the range is
                // read widened on each side by twice the longest form less one byte (and a GitHub token's reach),
                // clamped to the file, so each match is classified as the whole file classifies it; an occurrence
                // becomes the session's fake, every other match `*`, and only the range is copied out. The forms are
                // held for this read only.
                const forms = await formsNow(s);
                const lap = Math.max(fakeOverlap(forms), maskOverlap(forms));
                const from = Math.max(0, position - lap);
                const window = new Uint8Array(await f.blob.slice(from, Math.min(f.blob.size, position + n + lap)).arrayBuffer());
                const stored = onMasked ? window.slice(position - from, position - from + n) : null;
                fakeSecretBytes(window, forms);
                const bytes = window.subarray(position - from, position - from + n);
                // A descriptor closed, or a channel ended, while the range was read writes nothing into `dest`: the
                // window may already be another request's.
                if ((w ? wfds.get(fd) !== w : fds.get(fd) !== f) || disposed || session !== s) throw fsError("EBADF", "read", undefined, `bad descriptor ${fd}`);
                dest.set(bytes.subarray(0, n));
                // Only the range itself counts: a match in the widened window beside it is another range's.
                if (stored?.some((b, i) => b !== bytes[i])) onMasked!();
                return n;
            }),
            fstat: (fd) => call("fstat", async (s) => {
                const w = wfds.get(fd);
                if (w && w.session === s) return { kind: "file" as const, size: w.data.size, mtimeMs: (reader.deps.now ?? Date.now)(), birthtimeMs: 0, hidden: await isHidden(s, w.path), readonly: false };
                const f = fdOf(s, fd, "fstat");
                return statOf(s, f.path, f.node);
            }),
            close: (fd) => call("close", (s) => { fdOf(s, fd, "close"); fds.delete(fd); }),
            statfs: (path) => call("statfs", async (s): Promise<FsSpace> => {
                const p = canonical(path, "statfs");
                const { node: n } = await lookup(s, p, "statfs");
                if (!n) throw await missing(s, p, "statfs");
                return await reader.space(s, p);
            }),
            begin: () => call("begin", (s) => { const t = reader.nextId++; txns.set(t, s); return t; }),
            openWrite: (path, flags: WriteFlags, txn) => call("open", async (s) => {
                const w = await writer(s, path, flags, txn, "open");
                const wfd = reader.nextId++;
                wfds.set(wfd, w);
                return { wfd, size: w.data.size };
            }),
            copyFile: (from, to, flags: "w" | "x", txn) => call("copyfile", async (s) => {
                // The source as a read finds it, in agent/ or attached/; a folder is EISDIR, hidden is EACCES.
                const given = canonical(from, "copyfile");
                const { path: src, node: sn } = await lookup(s, given, "copyfile");
                if (!sn) throw await missing(s, given, "copyfile");
                if (sn.kind === "dir") throw fsError("EISDIR", "copyfile", given);
                if (await isHidden(s, src)) throw hiddenRefusal("copyfile", given);
                if (flags !== "w" && flags !== "x") throw fsError("EINVAL", "copyfile", given);
                const w = await writer(s, to, flags, txn, "copyfile");
                // The source's own bytes, as stored: they stay in this document and land as they are (the spec's copy
                // rule, FILE_ATTACHMENTS.md "Writes"), so code that reads the copy sees the fake, as it does the source.
                const data = await sn.blob!();
                if (!reader.fits(w, data.size)) {
                    forget(w);
                    const st = txs.get(w.txn);
                    if (st) st.items.splice(st.items.indexOf(w), 1);
                    throw fsError("ENOSPC", "copyfile", w.given, noSpace(w));
                }
                w.data = data;
                w.copyOf = { path: src, given };
                w.sealed = true;
            }),
            write: (wfd, position, bytes) => call("write", (s) => {
                const w = writerOf(s, wfd, "write");
                if (!Number.isInteger(position) || position < 0 || !(bytes instanceof Uint8Array) || bytes.length > FILES_CHUNK) throw fsError("EINVAL", "write", w.given);
                const size = Math.max(w.data.size, position + bytes.length);
                if (!reader.fits(w, size)) throw fsError("ENOSPC", "write", w.given, noSpace(w));
                // A copy: the caller's buffer is reused for the next chunk.
                w.data = overwrite(w.data, position, bytes.slice());
            }),
            truncate: (wfd, length) => call("ftruncate", (s) => {
                const w = writerOf(s, wfd, "ftruncate");
                if (!Number.isInteger(length) || length < 0) throw fsError("EINVAL", "ftruncate", w.given);
                if (!reader.fits(w, length)) throw fsError("ENOSPC", "ftruncate", w.given, noSpace(w));
                w.data = length <= w.data.size ? w.data.slice(0, length) : new Blob([w.data, zeros(length - w.data.size)]);
            }),
            closeWrite: (wfd) => call("close", (s) => {
                const w = writerOf(s, wfd, "close");
                w.sealed = true;
                wfds.delete(wfd as number);
            }),
            rename: (from, to, txn, opts) => change("rename", txn, async (s) => {
                const a = await writable(s, from, "rename"), b = await nameable(s, await writable(s, to, "rename"), "rename");
                if (a.node?.kind === "dir" && a.path !== b.path && await movesHidden(s, rel(a.path), rel(b.path))) throw movedHiddenRefusal("rename", a.given);
                return named({ op: "rename", from: rel(a.path), to: rel(b.path), ...(opts?.noReplace ? { noReplace: true as const } : {}) }, a, b);
            }),
            unlink: (path, txn) => reader.deps.runDelete && vol === reader.volumes.files && isAttachedFilePath(path) ? call("unlink", async (s) => {
                txnOf(s, txn, "unlink");
                await deleteAttached(s, canonical(path, "unlink"));
            }) : change("unlink", txn, async (s) => { const a = await writable(s, path, "unlink"); return named({ op: "unlink", path: rel(a.path) }, a); }),
            mkdir: (path, txn) => change("mkdir", txn, async (s) => {
                const p = canonical(path, "mkdir");
                if (p === "agent") throw fsError("EEXIST", "mkdir", p);
                const a = await nameable(s, await writable(s, p, "mkdir"), "mkdir");
                return named({ op: "mkdir", path: rel(a.path) }, a);
            }),
            rmdir: (path, txn) => change("rmdir", txn, async (s) => { const a = await writable(s, path, "rmdir"); return named({ op: "rmdir", path: rel(a.path) }, a); }),
            commitTx: (txn) => call("commit", async (s) => {
                const id = txnOf(s, txn, "commit");
                const st = txs.get(id);
                if (!st?.items.length) { discard(id, false); return; }
                // A file still open has nothing to commit yet: it commits at its close (ruling 75).
                if (st.items.some((i) => "sealed" in i && !i.sealed)) throw fsError("EINVAL", "commit", undefined, "EINVAL: a file of this transaction is still open");
                const writers = st.items.filter((i): i is Writer => "sealed" in i);
                for (const w of writers) if (!reader.fits(w, w.data.size)) throw fsError("ENOSPC", "commit", w.given, noSpace(w));
                // What an error of this commit names for a stored path: the path as its call wrote it.
                const written = new Map<string, string>();
                for (const i of st.items) for (const [k, v] of "sealed" in i ? [[i.path, i.given], ...(i.copyOf ? [[i.copyOf.path, i.copyOf.given]] : [])] : givenOf.get(i) ?? []) if (!written.has(k)) written.set(k, v);
                const shownPath = (stored: string): string => written.get(stored) ?? "agent/…";
                // The hide rule again: a path hidden since its file was opened is not written, as it is no longer read.
                for (const i of st.items) {
                    // A copy's source too: hidden since the call, its bytes do not land under another name.
                    const paths = "sealed" in i ? [i.path, ...(i.copyOf ? [i.copyOf.path] : [])] : i.op === "rename" ? [`agent/${i.from}`, `agent/${i.to}`] : [`agent/${i.path}`];
                    for (const p of paths) if (await isHidden(s, p)) throw hiddenRefusal("commit", shownPath(p));
                    // A folder's rename moves its subtree: a file under it hidden since the rename was queued stops it too.
                    if (!("sealed" in i) && i.op === "rename" && i.from !== i.to && (await agent!.node(s, i.from))?.kind === "dir" && await movesHidden(s, i.from, i.to)) throw movedHiddenRefusal("commit", shownPath(`agent/${i.from}`));
                }
                // The store's own check (agent-files.ts `HidePredicate`): the rule as the list stands at this recheck, asked
                // of every node the commit touches inside the store's transaction; a snapshot that cannot be had hides
                // every node.
                const seen = await reader.deps.hiddenAt!(s).catch(() => () => true);
                const storeHidden = (p: string): boolean => seen(`agent/${p}`);
                live("commit");
                if (txs.get(id) !== st) throw fsError("EBADF", "commit", undefined, `bad transaction ${String(txn)}`);
                txs.delete(id);
                txns.delete(id);
                // The quota again, inside the store's transaction: what another channel committed since this one's
                // files were opened counts.
                const quota = writers.length ? Math.min(...writers.map((w) => w.quota)) : undefined;
                // The splice (rulings 100 and 101): a fake or a marker in what is written takes P's own bytes where P
                // holds the value, read before the store's transaction and pinned by version inside it; P changed in
                // between is spliced once more, then the commit is EAGAIN and P is as it was.
                let records: SpliceRecord[] = [];
                const commitOnce = async (): Promise<void> => {
                    const planned = await spliced(s, st.items, shownPath);
                    records = planned.records;
                    // Every scope open on this channel for this session keeps what the commit replaces (a cell's edits).
                    const scopes = [...cells].filter(([, cs]) => cs === s).map(([sc]) => sc);
                    await agent!.commit(s, planned.ops, { hidden: storeHidden, ...(quota !== undefined && Number.isFinite(quota) ? { maxBytes: quota } : {}), ...(scopes.length ? { scopes } : {}) });
                };
                const changed = (e: unknown) => e instanceof AgentFilesError && e.code === "EAGAIN";
                try { await commitOnce().catch((e) => { if (changed(e)) return commitOnce(); throw e; }); }
                catch (e) {
                    for (const w of writers) forget(w);
                    if (changed(e)) for (const r of records) report({ ...r, restored: {}, literal: 0, refused: "changed" });
                    if (e instanceof AgentFilesError && e.code === "EACCES") throw storeRefusal(st.items, e.path, shownPath);
                    if (e instanceof AgentFilesError && e.code === "ENOSPC") throw fsError("ENOSPC", "commit", shownPath(`agent/${e.path}`), noSpace({ given: shownPath(`agent/${e.path}`), quota: quota! }));
                    // The browser ran out first: the store's transaction aborted, so nothing of it landed. Named by the
                    // last file the commit puts, as the quota's ENOSPC is.
                    if (isBrowserFull(e)) {
                        const last = writers[writers.length - 1];
                        const given = last?.given ?? "/files/agent";
                        throw fsError("ENOSPC", "commit", given, browserFull({ given, quota }));
                    }
                    if (e instanceof AgentFilesError) throw fsError(e.code, "commit", shownPath(`agent/${e.path}`));
                    throw e;
                }
                // What is stored now, for every other pending part's next chunk: the store's figure, or, when it cannot
                // be read, the last one plus what this commit grew by, never nothing (which would read as an empty store).
                const grew = writers.reduce((n, w) => n + w.data.size - w.was, 0);
                for (const w of writers) forget(w);
                for (const r of records) report(r);
                const now = await agent!.usage(s).catch(() => (reader.stored.get(s) ?? 0) + grew);
                reader.stored.set(s, now);
            }),
            abortTx: (txn) => call("abort", (s) => { discard(txnOf(s, txn, "abort"), false); }),
            callStart(id) { deletedAttached = 0; caller = id; },
            cellOpen() {
                deletedAttached = 0;
                const scope = "c" + [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, "0")).join("");
                if (agent && !disposed && session !== null) cells.set(scope, session);
                return scope;
            },
            async cellClose(scope) {
                const s = cells.get(scope);
                if (s === undefined || !agent) return null;
                cells.delete(scope);
                // The rows go however the close ends: a read, a mask or a rule that fails drops them all the same.
                try {
                    const forms = await formsNow(s);
                    // The hide rule now, not as it stood at the writes: a path hidden since is left out whole, BEFORE
                    // the sides are read, so it is never read and spends none of the budget.
                    const rows: CellTouched[] = [];
                    for (const r of await agent.cellRead(s, scope)) if (!(await isHidden(s, `agent/${r.path}`))) rows.push(r);
                    // The reads take time, and the rule and the secrets can change during them. A row the rule hides by
                    // the time its sides would be read is not read (`cellSides` asks again); one it hides by the last
                    // read is left out after it; and the rows are masked with every form known before OR after the
                    // reads, so a secret registered during them is masked and one removed during them still is.
                    const inputs = await cellSides(rows, (p) => maskName(p, forms), (p) => isHidden(s, p));
                    const late = await formsNow(s);
                    const shown: EditInput[] = [];
                    for (const inp of inputs) if (!(await isHidden(s, inp.path))) shown.push(inp);
                    return cellEdits(shown, { forms: late === forms ? forms : [...forms, ...late], hidden: () => false });
                } finally {
                    await agent.cellDrop(s, scope).catch(() => { /* the next document's start drops them */ });
                }
            },
            dispose() {
                // A file not committed when its channel goes is discarded, and reported (FILE_ATTACHMENTS.md, "A worker
                // evicted mid-file"); the previous version stands.
                for (const id of [...txs.keys()]) discard(id, true);
                dropCells();
                disposed = true;
                session = null;
                fds.clear();
                txns.clear();
            },
        };
    }
}

/**
 * A scope's touched files as the cell's edits read them, within {@link BEFORE_CELL_MAX} across both sides: in the order
 * of their MASKED paths (`key`), ties in the order the cell first touched them, never the real path's, which would let a
 * hidden part of a name decide which file pays. A file whose sides fit what is left is read whole; past it both its
 * sides are `budget`, and a side over {@link BEFORE_FILE_MAX}, or a before side whose copy was not kept, is not read.
 * The caller has already left out every row the hide rule hid when the close began; `hiddenNow` is asked again for
 * each row just before its sides would be read, and a row it hides is left out unread, spending none of the budget.
 * Paths become relative to `/files/`.
 * @param rows what the store's `cellRead` returned
 * @param key a path relative to `/files/` as a listing shows it (masked)
 * @param hiddenNow the live hide rule, for a path relative to `/files/`
 */
async function cellSides(rows: readonly CellTouched[], key: (path: string) => string, hiddenNow: (path: string) => Promise<boolean>): Promise<EditInput[]> {
    let left = BEFORE_CELL_MAX;
    const out: EditInput[] = [];
    /** Why a side cannot be read, if it cannot: too large, a before copy not kept as its path was hidden, or one dropped
     *  past the cell's total. */
    const why = (x: CellSide): EditSide["why"] => !x.existed ? undefined : x.size > BEFORE_FILE_MAX ? "large" : !x.blob ? (x.nocopy ? "nocopy" : "budget") : undefined;
    const keyed = [...rows].sort((a, b) => a.seq - b.seq).map((r) => ({ r, k: key(`agent/${r.path}`) }));
    for (const { r } of keyed.sort((a, b) => (a.k < b.k ? -1 : a.k > b.k ? 1 : 0))) {
        if (await hiddenNow(`agent/${r.path}`)) continue;
        const wb = why(r.before), wa = why(r.after);
        const need = (r.before.blob && !wb ? r.before.blob.size : 0) + (r.after.blob && !wa ? r.after.blob.size : 0);
        const fits = !wb && !wa && need <= left;
        const side = async (x: CellSide, w: EditSide["why"]): Promise<EditSide> => {
            const e: EditSide = { existed: x.existed, size: x.size };
            if (!x.existed) return e;
            if (w) e.why = w;
            else if (!fits) e.why = wb ?? wa ?? "budget";
            else if (x.blob) e.bytes = new Uint8Array(await x.blob.arrayBuffer());
            return e;
        };
        if (fits) left -= need;
        out.push({ path: `agent/${r.path}`, before: await side(r.before, wb), after: await side(r.after, wa), shared: r.shared });
    }
    return out;
}
