// agent-files.ts — the files a session's runs keep under `/files/agent/` (FILE_ATTACHMENTS.md, "Writes"): one IndexedDB
// database, opened from any extension realm, holding each file's stored Blob and a node per file and folder.

// The offscreen document's ranged reader writes it (ranged-reader.ts, at a transaction's commit) and reads it; the service
// worker opens the same database to delete a session's files when the session is deleted, and to answer the state
// inspector. A commit is ONE IndexedDB transaction over nodes and blobs, so a file is never half there. A file's version
// is minted at its commit, not hashed: hashing would read the whole file into memory. The person's attachments are not
// here; they are value-store rows (value-store.ts) and do not count toward the quota.

/** The database's name: its own, beside the value store's, so its lifetime (the session's) is not the value store's budget. */
export const AGENT_FILES_DB = "ml-agent-files";

const DB_VERSION = 3;
const NODES = "nodes";
const BLOBS = "blobs";
const LOST = "lost";
/** One record per open cell's scope: the bytes of before copies it keeps. */
const CELLS = "cells";
/** One row per file a scope touched: the file as the cell first found it. */
const BEFORE = "before";
/** What window.ml itself keeps for a session, listed under `/files/system/` to the person only (PYTHON_SNAPSHOT.md). No
 *  method that reads {@link NODES} reads it: it is in no run's listing, quota or count. */
const SYSTEM = "system";

/** The saved Python state's name, under `system/`: the one file there. */
export const PYTHON_STATE = "python-state";

/** A file window.ml keeps for a session, at `system/<path>`. Its bytes are in the blob store, under `blob`. */
export interface SystemNode { session: string; path: string; size: number; mtimeMs: number; version: string; blob: string }

/** A file as a cell first found it (FILE_ATTACHMENTS.md, "A cell's edits as diffs"). `orig` is the blob key it held
 *  then, while the bytes are still stored: live under some path (`kept` false) or kept for the cell alone (`kept` true). */
interface BeforeRow {
    session: string;
    scope: string;
    path: string;
    existed: boolean;
    size: number;
    version?: string;
    orig?: string;
    kept: boolean;
    shared: boolean;
    /** When the cell first touched the path, in this store's touch order: the order a close reads ties in, which no name
     *  decides. Absent on a row an older build wrote (read as 0). */
    seq?: number;
    /** Set when the path was hidden as its bytes left it, so no copy was kept and none counted: the close says "no
     *  earlier copy", never "budget", which would let a hidden file's size decide a visible one's line. */
    nocopy?: true;
}

/** One scope's running total of kept bytes. */
interface CellRec { session: string; scope: string; bytes: number }

/** One file or folder a session's runs made, at `path` relative to `agent/` (`notes/w.npy`; never empty). */
export interface AgentNode {
    session: string;
    path: string;
    /** The folder it is in, relative to `agent/` (`""` for `agent/` itself): the index a listing reads. */
    parent: string;
    kind: "file" | "dir";
    size: number;
    mtimeMs: number;
    birthtimeMs: number;
    /** A file's version, minted at each commit. */
    version?: string;
    /** A file's key in the blob store. */
    blob?: string;
}

/** One change of a commit, applied in order, each against what the ones before it left. A put with `ifVersion` lands
 *  only when the path holds that version when the put is applied (null: holds nothing), else the commit is EAGAIN: the
 *  splice of a fake read the file before the transaction (SECRET_HANDLES.md, rulings 100 and 101). A put with `copyOf`
 *  is a copy: `copyOf` is the stored file whose bytes `data` are, a path under `agent/` the store holds, asked of the
 *  hide predicate as the put's own path is. A rename with `noReplace` is EEXIST when anything at all is at `to`, itself
 *  included, asked inside the transaction: the person's rename (FILE_MANAGE.md). Without it a rename replaces a file or an
 *  empty folder, as POSIX does and as `ml.fs` and Python rely on. */
export type AgentOp =
    | { op: "put"; path: string; data: Blob; ifVersion?: string | null; copyOf?: string }
    | { op: "mkdir"; path: string }
    | { op: "rmdir"; path: string }
    | { op: "unlink"; path: string }
    | { op: "rename"; from: string; to: string; noReplace?: true };

/**
 * Whether a path under `agent/` (relative to it, `d/x.txt`) is hidden: the reader's hide rule bound to one session's list
 * as the commit starts (FILE_ATTACHMENTS.md, "A hidden file"). Synchronous, since an IndexedDB transaction ends at the
 * first await that leaves it no request; anything but `false`, a throw included, counts as hidden. The store keeps no
 * list, pattern or value: only this predicate's answers, and it logs none of them.
 */
export type HidePredicate = (path: string) => boolean;

/** A file whose pending part was discarded before it could commit: its writer went (FILE_ATTACHMENTS.md, "A worker evicted mid-file"). */
export interface LostWrite {
    session: string;
    /** The file's path, relative to `/files/` (`agent/w.npy`). */
    path: string;
    at: number;
    /** Why it was discarded: `channel-ended` when the front end's channel closed with the file still open. */
    reason: "channel-ended";
}

/** The largest file whose bytes from before a cell are kept until the cell ends, so its edits can be shown as a diff
 *  (FILE_ATTACHMENTS.md, "A cell's edits as diffs"): a larger file gets its sizes and whether it changed, never a copy. */
export const BEFORE_FILE_MAX = 1024 * 1024;

/** The most bytes of before copies one cell keeps, across its files: past it a file it replaces is dropped as without a
 *  cell, and shows its sizes only. Also the most a cell's close reads of the files as they are after it. */
export const BEFORE_CELL_MAX = 8 * 1024 * 1024;

/** How long an open waits for an older connection to let the database upgrade before it fails. */
export const OPEN_BLOCKED_MS = 5_000;

/** One side of a file a cell touched: as the cell found it, or as it left it. `blob` is there only when the bytes are
 *  still held: before, a kept copy (or the original still stored under another path); after, the stored file. */
export interface CellSide { existed: boolean; size: number; version?: string; blob?: Blob; nocopy?: true }

/** A file a cell touched (relative to `agent/`), with both sides; `shared` when another cell, or a writer with no cell,
 *  touched it while this cell was open; `seq` its place in the order the cell first touched its files. */
export interface CellTouched { path: string; before: CellSide; after: CellSide; shared: boolean; seq: number }

/** The most discard notes one session keeps: the newest win. */
export const LOST_KEPT = 50;

/** A commit refused by what is stored: the errno and the path (relative to `agent/`) it names. */
export class AgentFilesError extends Error {
    constructor(readonly code: "ENOENT" | "EEXIST" | "ENOTDIR" | "EISDIR" | "ENOTEMPTY" | "EINVAL" | "ENOSPC" | "EAGAIN" | "EACCES", readonly path: string) {
        super(`${code}: ${path}`);
    }
}

/** Settle an IDBRequest as a promise. */
const done = <T>(req: IDBRequest<T>): Promise<T> => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
/** Settle a transaction as a promise. */
const committed = (tx: IDBTransaction): Promise<void> => new Promise((res, rej) => { tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error); tx.onabort = () => rej(tx.error); });

/** The folder a path is in (`""` for a top-level name). */
export const parentOf = (path: string): string => { const i = path.lastIndexOf("/"); return i < 0 ? "" : path.slice(0, i); };

/** A fresh version or blob key: random, so two commits of one path never share one. */
const mint = (prefix: string): string => prefix + [...crypto.getRandomValues(new Uint8Array(8))].map((x) => x.toString(16).padStart(2, "0")).join("");

/**
 * THE STORE of a session's run-made files. Every method opens its own transaction, so the service worker and the
 * offscreen document may both use it.
 */
export class AgentFiles {
    private db: Promise<IDBDatabase> | null = null;   // state: cache — a handle to the database
    private readonly idb: IDBFactory | undefined;
    private readonly dbName: string;
    private readonly now: () => number;

    private readonly blockedMs: number;
    private touchSeq = 0;   // state: plumbing — orders first touches; a cell's rows are dropped when the document restarts

    constructor(o: { idb?: IDBFactory; dbName?: string; now?: () => number; blockedMs?: number } = {}) {
        // Resolved at the first open, not here: a realm without IndexedDB may still build the reader that holds this.
        this.idb = o.idb;
        this.dbName = o.dbName ?? AGENT_FILES_DB;
        this.now = o.now ?? Date.now;
        this.blockedMs = o.blockedMs ?? OPEN_BLOCKED_MS;
    }

    private open(): Promise<IDBDatabase> {
        if (!this.db) this.db = new Promise((res, rej) => {
            const req = (this.idb ?? indexedDB).open(this.dbName, DB_VERSION);
            let gaveUp = false, timer: ReturnType<typeof setTimeout> | undefined;
            req.onupgradeneeded = (ev) => {
                const db = req.result;
                if (ev.oldVersion < 1) {
                    const nodes = db.createObjectStore(NODES, { keyPath: ["session", "path"] });
                    nodes.createIndex("session", "session");
                    nodes.createIndex("parent", ["session", "parent"]);
                    db.createObjectStore(BLOBS);
                    db.createObjectStore(LOST, { autoIncrement: true }).createIndex("session", "session");
                }
                if (ev.oldVersion < 2) {
                    db.createObjectStore(CELLS, { keyPath: ["session", "scope"] }).createIndex("session", "session");
                    const before = db.createObjectStore(BEFORE, { keyPath: ["session", "scope", "path"] });
                    before.createIndex("session", "session");
                    before.createIndex("scope", ["session", "scope"]);
                    before.createIndex("path", ["session", "path"]);
                    before.createIndex("orig", ["session", "orig"]);
                }
                if (ev.oldVersion < 3) db.createObjectStore(SYSTEM, { keyPath: ["session", "path"] }).createIndex("session", "session");
            };
            // An older connection that will not close (one with no versionchange handler) would leave this open waiting
            // for ever: give up after blockedMs, and close the connection if it arrives after all.
            req.onblocked = () => {
                if (timer === undefined) timer = setTimeout(() => {
                    gaveUp = true; this.db = null;
                    rej(new Error("the files store is held open by an older connection"));
                }, this.blockedMs);
            };
            req.onsuccess = () => {
                clearTimeout(timer);
                const db = req.result;
                if (gaveUp) { db.close(); return; }
                // A newer version wants the database: let it, and open afresh at the next call.
                db.onversionchange = () => { db.close(); if (this.db === p) this.db = null; };
                res(db);
            };
            req.onerror = () => { clearTimeout(timer); if (!gaveUp) { this.db = null; rej(req.error); } };
        });
        const p = this.db;
        return p;
    }

    /** The node at `path` (relative to `agent/`), or null. */
    async node(session: string, path: string): Promise<AgentNode | null> {
        const db = await this.open();
        return (await done(db.transaction(NODES).objectStore(NODES).get([session, path])) as AgentNode | undefined) ?? null;
    }

    /** The nodes directly in the folder `dir` (relative to `agent/`, `""` for `agent/` itself). */
    async children(session: string, dir: string): Promise<AgentNode[]> {
        const db = await this.open();
        return await done(db.transaction(NODES).objectStore(NODES).index("parent").getAll([session, dir])) as AgentNode[];
    }

    /** Every node of a session. */
    async all(session: string): Promise<AgentNode[]> {
        const db = await this.open();
        return await done(db.transaction(NODES).objectStore(NODES).index("session").getAll(session)) as AgentNode[];
    }

    /** What a session's files take, at their stored size: what the quota counts. */
    async usage(session: string): Promise<number> {
        return (await this.stats(session)).bytes;
    }

    /**
     * How many files a session's runs made under `agent/`, folders not counted, and what they take: one read of the
     * session's nodes, never a walk of its folders. What the files panel's header shows.
     * @param session the session
     */
    async stats(session: string): Promise<{ files: number; bytes: number }> {
        let files = 0, bytes = 0;
        for (const x of await this.all(session)) if (x.kind === "file") { files++; bytes += x.size; }
        return { files, bytes };
    }

    /** A stored file's bytes, by its node's `blob`. Throws when they are gone. */
    async blob(key: string): Promise<Blob> {
        const db = await this.open();
        const b = await done(db.transaction(BLOBS).objectStore(BLOBS).get(key)) as Blob | undefined;
        if (!b) throw new Error("the file's bytes are gone");
        return b;
    }

    /** What is kept for a session under `system/`, or every session's with none named. */
    async system(session?: string): Promise<SystemNode[]> {
        const db = await this.open(), rows = db.transaction(SYSTEM).objectStore(SYSTEM);
        return await done(session === undefined ? rows.getAll() : rows.index("session").getAll(session)) as SystemNode[];
    }

    /**
     * Put a file under `system/`, replacing the one there, in one transaction: a write cut off leaves the old one whole.
     * @param session the session
     * @param path its name there ({@link PYTHON_STATE})
     * @param data its bytes
     * @param ifVersion the version that was there when the caller began, or null for none: when another is there now (the
     *   person deleted it meanwhile, say) nothing is written
     * @returns the stored node, or null when nothing was written
     */
    async systemPut(session: string, path: string, data: Blob, ifVersion: string | null): Promise<SystemNode | null> {
        const db = await this.open();
        const tx = db.transaction([SYSTEM, BLOBS], "readwrite");
        const rows = tx.objectStore(SYSTEM), blobs = tx.objectStore(BLOBS);
        const was = await done(rows.get([session, path])) as SystemNode | undefined;
        if ((was?.version ?? null) !== ifVersion) { await committed(tx); return null; }
        const node: SystemNode = { session, path, size: data.size, mtimeMs: this.now(), version: mint("s"), blob: mint("b") };
        blobs.put(data, node.blob);
        if (was) blobs.delete(was.blob);
        rows.put(node);
        await committed(tx);
        return node;
    }

    /**
     * Delete a file under `system/` and its bytes.
     * @param session the session
     * @param path its name there
     * @param version only when this is the version there; any when left out
     * @returns what went, or null when there was none
     */
    async systemDelete(session: string, path: string, version?: string): Promise<SystemNode | null> {
        const db = await this.open();
        const tx = db.transaction([SYSTEM, BLOBS], "readwrite");
        const was = await done(tx.objectStore(SYSTEM).get([session, path])) as SystemNode | undefined;
        const goes = !!was && (version === undefined || was.version === version);
        if (goes) { tx.objectStore(SYSTEM).delete([session, path]); tx.objectStore(BLOBS).delete(was.blob); }
        await committed(tx);
        return goes ? was : null;
    }

    /** Every session that has files, discard notes or a saved state here, for the sweep of unheld files: those with files first, in key order. */
    async sessions(): Promise<string[]> {
        const db = await this.open();
        const tx = db.transaction([NODES, LOST, SYSTEM]);
        const keys = await done(tx.objectStore(NODES).getAllKeys()) as unknown as [string, string][];
        const lost = await done(tx.objectStore(LOST).getAll()) as LostWrite[];
        const system = await done(tx.objectStore(SYSTEM).getAllKeys()) as unknown as [string, string][];
        return [...new Set([...keys.map((k) => k[0]), ...lost.map((l) => l.session), ...system.map((k) => k[0])])];
    }

    /**
     * Apply `ops` for one session as ONE transaction: every change lands, or none does (an error aborts it, and the
     * stored files are as they were). A folder must exist before something is put in it; `agent/` itself always does.
     * The LAST commit of a path wins: a put replaces whatever the path holds now, whoever wrote it. With `maxBytes`, the
     * session's files after the commit are measured inside the same transaction, so a commit landing between this
     * one's check and its write cannot take the session past it. `hidden` is REQUIRED: every node a change touches, as
     * the changes before it left the tree, is asked of it inside the transaction (a put's path and a copy's source, a
     * made or removed file or folder, a rename's source and destination and every node under either), and a hidden one
     * refuses the commit; a commit with none is refused before anything is read.
     * `scopes` names the open cells the commit belongs to: each records, at its first touch of a file, the file as it found
     * it, in the same transaction (FILE_ATTACHMENTS.md, "A cell's edits as diffs"); with none, every scope's row of a path
     * the commit touches is marked shared.
     * `removeHidden` lets this commit's `unlink`s and `rmdir`s take a hidden node: the person's own delete, and no other
     * caller (FILE_MANAGE.md, "Hidden and masked rows"). Every other op is still asked of `hidden`, and a hidden file it
     * removes leaves no copy behind for an open cell.
     * @throws {AgentFilesError} the first change what is stored refuses; EACCES, naming the path, for a hidden node;
 *  ENOSPC, naming the last file put, past `maxBytes`; EAGAIN, naming the path, when a put's `ifVersion` is not what the
 *  path holds; EINVAL, naming it, for a `copyOf` that is not a path under `agent/`
     * @throws {TypeError} when `opts.hidden` is not a function
     */
    async commit(session: string, ops: readonly AgentOp[], opts: { hidden: HidePredicate; maxBytes?: number; scopes?: readonly string[]; removeHidden?: true }): Promise<void> {
        const pred = (opts as { hidden?: unknown } | undefined)?.hidden;
        if (typeof pred !== "function") throw new TypeError("AgentFiles.commit: no hide predicate");
        if (!ops.length) return;
        const guard = (p: string): void => {
            let hidden: unknown;
            try { hidden = (pred as HidePredicate)(p); } catch { hidden = true; }
            if (hidden !== false) throw new AgentFilesError("EACCES", p);
        };
        const guardRemoval = opts.removeHidden === true ? () => {} : guard;
        const scopes = [...new Set(opts.scopes ?? [])];
        const db = await this.open();
        const tx = db.transaction([NODES, BLOBS, CELLS, BEFORE], "readwrite");
        const nodes = tx.objectStore(NODES), blobs = tx.objectStore(BLOBS);
        const cells = tx.objectStore(CELLS), before = tx.objectStore(BEFORE);
        const at = this.now();
        const get = async (p: string) => (await done(nodes.get([session, p])) as AgentNode | undefined) ?? null;
        const dirOk = async (p: string) => {
            if (p === "") return;
            const d = await get(p);
            if (!d) throw new AgentFilesError("ENOENT", p);
            if (d.kind !== "dir") throw new AgentFilesError("ENOTDIR", p);
        };
        const hasKids = async (p: string) => (await done(nodes.index("parent").count([session, p]))) > 0;
        // A file this commit changes, moves or removes, as it is before the change (null: nothing there). Each scope that
        // has no row for the path yet records the file as it finds it; a path another scope, or a commit with no scope,
        // also touches is shared in every scope that has it, and so is every path of a commit naming more than one scope.
        const touch = async (p: string, n: AgentNode | null): Promise<void> => {
            if (n?.kind === "dir") return;
            const rows = await done(before.index("path").getAll([session, p])) as BeforeRow[];
            const mine = new Set(rows.filter((r) => scopes.includes(r.scope)).map((r) => r.scope));
            const shared = scopes.length !== 1 || rows.some((r) => r.scope !== scopes[0]);
            if (shared) for (const r of rows) if (!r.shared) before.put({ ...r, shared: true } satisfies BeforeRow);
            for (const scope of scopes) {
                if (mine.has(scope)) continue;
                const row: BeforeRow = { session, scope, path: p, existed: !!n, size: n?.size ?? 0, kept: false, shared, seq: this.touchSeq++ };
                if (n?.version) row.version = n.version;
                if (n?.blob) row.orig = n.blob;
                before.put(row);
            }
        };
        // A file's bytes leave its path. They are kept when a scope's row holds them as its before side, the file is at
        // most BEFORE_FILE_MAX and the scope's copies stay within BEFORE_CELL_MAX; otherwise each row holding them becomes
        // stat-only, and once no row keeps them they are deleted as without a cell. A row whose path the predicate hides
        // now keeps no copy and adds nothing to the cell's bytes (`nocopy`): a hidden file's size must not decide which
        // visible file the budget runs out on. The guard refuses a write to a path hidden at the commit, so this answer
        // differs from the guard's only when the rule changes between the two: defence in depth.
        const dropFile = async (n: AgentNode): Promise<void> => {
            if (!n.blob) return;
            const rows = await done(before.index("orig").getAll([session, n.blob])) as BeforeRow[];
            let keep = false;
            for (const r of rows) {
                if (r.kept) { keep = true; continue; }
                let hid: unknown;
                try { hid = (pred as HidePredicate)(r.path); } catch { hid = true; }
                if (hid !== false) {
                    const { orig: _gone, ...stat } = r;
                    before.put({ ...stat, nocopy: true } satisfies BeforeRow);
                    continue;
                }
                const rec = (await done(cells.get([session, r.scope])) as CellRec | undefined) ?? { session, scope: r.scope, bytes: 0 };
                if (n.size <= BEFORE_FILE_MAX && rec.bytes + n.size <= BEFORE_CELL_MAX) {
                    cells.put({ ...rec, bytes: rec.bytes + n.size } satisfies CellRec);
                    before.put({ ...r, kept: true } satisfies BeforeRow);
                    keep = true;
                } else {
                    const { orig: _gone, ...stat } = r;
                    before.put(stat satisfies BeforeRow);
                }
            }
            if (!keep) blobs.delete(n.blob);
        };
        const work = (async () => {
            for (const o of ops) {
                if (o.op === "put") {
                    guard(o.path);
                    if (o.copyOf !== undefined) {
                        const c: unknown = o.copyOf;
                        if (typeof c !== "string" || c === "" || c.startsWith("/") || c.split("/").some((g) => g === "" || g === "." || g === "..")) throw new AgentFilesError("EINVAL", String(c));
                        guard(c);
                        const src = await get(c);
                        if (!src) throw new AgentFilesError("ENOENT", c);
                        if (src.kind === "dir") throw new AgentFilesError("EISDIR", c);
                    }
                    await dirOk(parentOf(o.path));
                    const old = await get(o.path);
                    if (old?.kind === "dir") throw new AgentFilesError("EISDIR", o.path);
                    if (o.ifVersion !== undefined && (old?.version ?? null) !== o.ifVersion) throw new AgentFilesError("EAGAIN", o.path);
                    await touch(o.path, old);
                    if (old) await dropFile(old);
                    const key = mint("b");
                    blobs.put(o.data, key);
                    nodes.put({ session, path: o.path, parent: parentOf(o.path), kind: "file", size: o.data.size, mtimeMs: at, birthtimeMs: old?.birthtimeMs ?? at, version: mint("w"), blob: key } satisfies AgentNode);
                } else if (o.op === "mkdir") {
                    guard(o.path);
                    await dirOk(parentOf(o.path));
                    if (await get(o.path)) throw new AgentFilesError("EEXIST", o.path);
                    nodes.put({ session, path: o.path, parent: parentOf(o.path), kind: "dir", size: 0, mtimeMs: at, birthtimeMs: at } satisfies AgentNode);
                } else if (o.op === "rmdir") {
                    // A folder is removed only empty: a recursive remove reaches the store one node at a time.
                    guardRemoval(o.path);
                    const d = await get(o.path);
                    if (!d) throw new AgentFilesError("ENOENT", o.path);
                    if (d.kind !== "dir") throw new AgentFilesError("ENOTDIR", o.path);
                    if (await hasKids(o.path)) throw new AgentFilesError("ENOTEMPTY", o.path);
                    nodes.delete([session, o.path]);
                } else if (o.op === "unlink") {
                    guardRemoval(o.path);
                    const f = await get(o.path);
                    if (!f) throw new AgentFilesError("ENOENT", o.path);
                    if (f.kind === "dir") throw new AgentFilesError("EISDIR", o.path);
                    await touch(o.path, f);
                    await dropFile(f);
                    nodes.delete([session, o.path]);
                } else {
                    const { from, to } = o;
                    guard(from);
                    guard(to);
                    const src = await get(from);
                    if (!src) throw new AgentFilesError("ENOENT", from);
                    if (o.noReplace && await get(to)) throw new AgentFilesError("EEXIST", to);
                    if (from === to) continue;
                    if (to.startsWith(from + "/")) throw new AgentFilesError("EINVAL", to);
                    await dirOk(parentOf(to));
                    const dst = await get(to);
                    if (dst) {
                        if (src.kind === "file" && dst.kind === "dir") throw new AgentFilesError("EISDIR", to);
                        if (src.kind === "dir" && dst.kind === "file") throw new AgentFilesError("ENOTDIR", to);
                        if (dst.kind === "dir" && await hasKids(to)) throw new AgentFilesError("ENOTEMPTY", to);
                    }
                    if (src.kind === "file") { await touch(from, src); await touch(to, dst); }
                    if (dst) {
                        await dropFile(dst);
                        nodes.delete([session, to]);
                    }
                    // A folder moves with everything under it.
                    const moved = src.kind === "dir" ? (await done(nodes.index("session").getAll(session)) as AgentNode[]).filter((n) => n.path.startsWith(from + "/")) : [];
                    // The rule is by path: a node under the folder is asked where it leaves and where it lands.
                    for (const n of moved) { guard(n.path); guard(to + n.path.slice(from.length)); }
                    for (const n of moved) if (n.kind === "file") { await touch(n.path, n); await touch(to + n.path.slice(from.length), null); }
                    for (const n of [src, ...moved]) {
                        nodes.delete([session, n.path]);
                        const path = to + n.path.slice(from.length);
                        nodes.put({ ...n, path, parent: parentOf(path), ...(n === src ? { mtimeMs: at } : {}) });
                    }
                }
            }
            const lastPut = [...ops].reverse().find((o): o is Extract<AgentOp, { op: "put" }> => o.op === "put");
            if (opts.maxBytes !== undefined && lastPut) {
                const all = await done(nodes.index("session").getAll(session)) as AgentNode[];
                if (all.reduce((n, x) => n + (x.kind === "file" ? x.size : 0), 0) > opts.maxBytes) throw new AgentFilesError("ENOSPC", lastPut.path);
            }
        })();
        try { await work; } catch (e) { try { tx.abort(); } catch { /* finished */ } await committed(tx).catch(() => {}); throw e; }
        await committed(tx);
    }

    /** Delete every file and folder of a session: the session was deleted. Returns how many nodes went. */
    async forgetSession(session: string): Promise<number> {
        return (await this.forgetSessionSized(session)).nodes;
    }

    /**
     * Delete every file, folder, discard note, open cell's row and saved state of a session, as ONE transaction, and say what
     * went: how many nodes, and the bytes as stored, read in the same transaction as the delete. `bytes` counts all of it, and
     * `system` is the part of it that was under `system/`.
     * @param session the session
     */
    async forgetSessionSized(session: string): Promise<{ nodes: number; bytes: number; system: number }> {
        const db = await this.open();
        const tx = db.transaction([NODES, BLOBS, LOST, CELLS, BEFORE, SYSTEM], "readwrite");
        const nodes = tx.objectStore(NODES);
        const all = await done(nodes.index("session").getAll(session)) as AgentNode[];
        let bytes = 0;
        for (const n of all) { if (n.kind === "file") bytes += n.size; if (n.blob) tx.objectStore(BLOBS).delete(n.blob); nodes.delete([session, n.path]); }
        // The session's open cells go with it: their rows, and the copies they kept.
        const before = tx.objectStore(BEFORE);
        for (const r of await done(before.index("session").getAll(session)) as BeforeRow[]) {
            if (r.kept && r.orig) tx.objectStore(BLOBS).delete(r.orig);
            before.delete([session, r.scope, r.path]);
        }
        const cells = tx.objectStore(CELLS);
        for (const k of await done(cells.index("session").getAllKeys(session))) cells.delete(k);
        const lost = tx.objectStore(LOST);
        for (const k of await done(lost.index("session").getAllKeys(session))) lost.delete(k);
        let system = 0;
        for (const n of await done(tx.objectStore(SYSTEM).index("session").getAll(session)) as SystemNode[]) {
            system += n.size;
            tx.objectStore(BLOBS).delete(n.blob);
            tx.objectStore(SYSTEM).delete([session, n.path]);
        }
        await committed(tx);
        return { nodes: all.length, bytes: bytes + system, system };
    }

    /**
     * What one cell's scope touched, read in one transaction: every file it changed, made or removed, in path order, as it
     * first found it and as it is now. A before side has its bytes only while they are still stored (a kept copy, or the
     * original still stored under some path); a file past the bounds has its size and version only.
     * @param session the session
     * @param scope the scope the cell's commits named
     */
    async cellRead(session: string, scope: string): Promise<CellTouched[]> {
        const db = await this.open();
        const tx = db.transaction([BEFORE, NODES, BLOBS]);
        const rows = await done(tx.objectStore(BEFORE).index("scope").getAll([session, scope])) as BeforeRow[];
        const out: CellTouched[] = [];
        for (const r of rows) {
            const b: CellSide = { existed: r.existed, size: r.size };
            if (r.version) b.version = r.version;
            if (r.nocopy) b.nocopy = true;
            if (r.orig) { const blob = await done(tx.objectStore(BLOBS).get(r.orig)) as Blob | undefined; if (blob) b.blob = blob; }
            const n = (await done(tx.objectStore(NODES).get([session, r.path])) as AgentNode | undefined) ?? null;
            const after: CellSide = { existed: n?.kind === "file", size: n?.kind === "file" ? n.size : 0 };
            if (n?.kind === "file") {
                if (n.version) after.version = n.version;
                if (n.blob) { const blob = await done(tx.objectStore(BLOBS).get(n.blob)) as Blob | undefined; if (blob) after.blob = blob; }
            }
            out.push({ path: r.path, before: b, after, shared: r.shared, seq: r.seq ?? 0 });
        }
        // In the order the cell first touched them: never the real path's, which would order names a mask hides.
        return out.sort((x, y) => x.seq - y.seq);
    }

    /**
     * Drop one scope's rows and the before copies only it kept, in one transaction: the cell ended. A copy another scope's
     * row still holds stays.
     * @param session the session
     * @param scope the scope
     */
    async cellDrop(session: string, scope: string): Promise<void> {
        const db = await this.open();
        const tx = db.transaction([BEFORE, CELLS, BLOBS], "readwrite");
        const before = tx.objectStore(BEFORE);
        const rows = await done(before.index("scope").getAll([session, scope])) as BeforeRow[];
        for (const r of rows) before.delete([session, scope, r.path]);
        tx.objectStore(CELLS).delete([session, scope]);
        for (const r of rows) {
            if (!r.kept || !r.orig) continue;
            const left = await done(before.index("orig").count([session, r.orig]));
            if (!left) tx.objectStore(BLOBS).delete(r.orig);
        }
        await committed(tx);
    }

    /** Drop every scope's rows and kept copies, across sessions, in one transaction: the document that held the cells open
     *  is gone. Returns how many rows went. */
    async cellDropAll(): Promise<number> {
        const db = await this.open();
        const tx = db.transaction([BEFORE, CELLS, BLOBS], "readwrite");
        const rows = await done(tx.objectStore(BEFORE).getAll()) as BeforeRow[];
        for (const r of rows) if (r.kept && r.orig) tx.objectStore(BLOBS).delete(r.orig);
        tx.objectStore(BEFORE).clear();
        tx.objectStore(CELLS).clear();
        await committed(tx);
        return rows.length;
    }

    /** Note a discarded write, keeping at most {@link LOST_KEPT} per session (the oldest go). */
    async noteLost(rec: LostWrite): Promise<void> {
        const db = await this.open();
        const tx = db.transaction(LOST, "readwrite");
        const lost = tx.objectStore(LOST);
        lost.add(rec);
        const keys = await done(lost.index("session").getAllKeys(rec.session));
        // Keys are ascending, the new note's included: the oldest are first.
        for (const k of keys.slice(0, Math.max(0, keys.length - LOST_KEPT))) lost.delete(k);
        await committed(tx);
    }

    /** A session's discard notes, oldest first. */
    async lost(session: string): Promise<LostWrite[]> {
        const db = await this.open();
        return await done(db.transaction(LOST).objectStore(LOST).index("session").getAll(session)) as LostWrite[];
    }
}
