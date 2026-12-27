// files-reader.ts — the shape of the ONE ranged reader under `/files`, as its front ends call it (FILE_ATTACHMENTS.md,
// "`/files/` read by range, and `ml.fs`"; v3 as agreed between the session-store and async lanes, 2026-11-19).

import { INVISIBLE } from "../agent/security";

/** What {@link quotedPath} escapes: the quote that delimits the path, the backslash that escapes in it, C0, DEL and C1
 *  controls, the two Unicode line separators, a lone surrogate (which no UTF-8 carries), and every character that draws
 *  nothing or reorders the text around it. */
const PATH_ESCAPED = new RegExp(`['\\\\\\u0000-\\u001f\\u007f-\\u009f\\u2028\\u2029]|\\p{Cs}|${INVISIBLE.source}`, "gu");

/** The most characters of a path {@link quotedPath} shows; the rest is counted, not shown. */
export const PATH_SHOWN_MAX = 200;

/**
 * A path as a message the model reads may quote it: in single quotes, as Node's own errors quote one, so a plain path
 * reads exactly as Node's. Each character that could end the quote, start a line or hide itself is written as its
 * JavaScript escape (`\u{A}`), so the quoted text is a string literal that names the same file, and a name a script
 * chose (a page's text it copied, say) can neither forge a second line nor step out of the quote and speak as the
 * worker. Past {@link PATH_SHOWN_MAX} characters the path is cut, and the line says how long it was.
 * @param p the path, as written
 * @param max the most characters the whole quoted text may take, its count of a cut path included; absent, the cut is
 *   {@link PATH_SHOWN_MAX} characters of the path, as errors quote one. Cut by character, never inside an escape.
 * @param whole with `max`, how many characters the whole path has when `p` is only its start (a path stored cut)
 */
export function quotedPath(p: string, max?: number, whole?: number): string {
    const chars = [...p];
    const esc = (c: string): string => c.replace(PATH_ESCAPED, (x) => `\\u{${(x.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`);
    if (max === undefined) {
        const shown = (chars.length > PATH_SHOWN_MAX ? chars.slice(0, PATH_SHOWN_MAX).join("") : p).replace(PATH_ESCAPED, (c) => `\\u{${(c.codePointAt(0) ?? 0).toString(16).toUpperCase()}}`);
        return chars.length > PATH_SHOWN_MAX ? `'${shown}'... (${chars.length} characters)` : `'${shown}'`;
    }
    const count = Math.max(whole ?? 0, chars.length);
    const all = `'${chars.map(esc).join("")}'`;
    if (count === chars.length && all.length <= max) return all;
    const tail = `'... (${count} characters)`;
    let shown = "";
    for (const c of chars) { const e = esc(c); if (1 + shown.length + e.length + tail.length > max) break; shown += e; }
    return `'${shown}${tail}`;
}

/** A Node-shaped file system error: what every refused call of the reader rejects with, and nothing else. */
export interface FsError {
    code: FsErrorCode;
    syscall: string;
    /** The path as the caller spelled it, when the call named one. */
    path?: string;
    message: string;
    /** Which rule an EACCES is: a hidden file, a name two entries share, or a reserved name; `name` on an EINVAL is a new
     *  name with a refused character; `deleted` on an ENOENT is an attached file the person deleted, and `message` is then
     *  the sentence saying so. `files-edit` on an EROFS is a change under `attached/` that
     *  was not made, its `message` the sentence saying so. For code beside the reader; only `deleted` and `files-edit` cross
     *  Python's wire (files-wire.ts). */
    why?: "hidden" | "shared" | "reserved" | "name" | "deleted" | "files-edit";
}

/** The error codes the reader answers with; each maps one to one onto an errno in the Python mount. */
export type FsErrorCode = "ENOENT" | "ENOTDIR" | "EISDIR" | "EBADF" | "EACCES" | "EROFS" | "EEXIST" | "ENOSPC" | "ENOTEMPTY" | "EINVAL" | "EIO" | "EAGAIN" | "ENOSYS";

/** What `stat` answers for one path. `hidden` files are listed but their bytes are never read (EACCES). */
export interface FileStat {
    kind: "file" | "dir";
    size: number;
    mtimeMs: number;
    birthtimeMs: number;
    hidden: boolean;
    readonly: boolean;
}

/** One page of a directory's listing: each entry carries its stat; `next` is the cursor of the page after it. */
export interface DirPage {
    entries: Array<{ name: string } & FileStat & DirEntryDetail>;
    next?: string;
}

/** What a listing with `detail` adds to an entry, for the person's own file browser on this device only (SESSION_CONTRACT.md,
 *  `files.list`): never asked by `ml.fs`, Python's mount or a hub client's listing. */
export interface DirEntryDetail {
    /** the stored name, only where it differs from the shown `name` */
    realName?: string;
    /** a hidden entry's deciding rule: a policy id, or a default's `default:<name>` */
    hiddenBy?: string;
    /** a hidden entry's way out: `remove` when the deciding rule is a session `hide` whose source is exactly this entry's
     *  stored path, `show` otherwise (a session `show` on the path then wins) */
    unhide?: "remove" | "show";
}

/**
 * What `statfs` answers for a path under `/files` (FILE_ATTACHMENTS.md, "Space and mounts"): this session's quota for
 * the files its runs make, what they take now with every open file's pending part counted, and the browser's estimate
 * of the storage it has left, in bytes. A reader with no quota answers ENOSYS instead (only a reader built without one,
 * in tests: the offscreen document always has one).
 */
export interface FsSpace {
    /** The `filesQuotaMB` setting, in bytes. */
    quota: number;
    /** This session's stored files under `agent/`, plus what every file open for writing adds now. */
    used: number;
    /** The browser's own estimate of the storage it has left (`navigator.storage.estimate`), rounded by the browser; null
     *  where it gives none. */
    browserFree: number | null;
}

/** Node's `StatFs`, as `ml.fs.statfs` and Python's `os.statvfs` on `/files` give it. */
export interface StatFsFigures { type: number; bsize: number; blocks: number; bfree: number; bavail: number; files: number; ffree: number }

/**
 * {@link FsSpace} as a file system's figures, in blocks of one byte so every figure is a byte count. The total is the
 * quota; what a write may still take is the quota left, or the browser's estimate where that is smaller. With no
 * estimate it is the quota left, which is exact about the quota. No inode limit, so `files` and `ffree` are 0, as Linux
 * reports a file system without one.
 * @param s the reader's answer
 */
export function statFsOf(s: FsSpace): StatFsFigures {
    const left = Math.max(0, s.quota - s.used);
    const free = Math.floor(s.browserFree === null ? left : Math.min(left, s.browserFree));
    return { type: 0, bsize: 1, blocks: s.quota, bfree: free, bavail: free, files: 0, ffree: 0 };
}

/** How `openWrite` starts the pending part: empty, seeded by reference with the version it replaces, or only if new. */
export type WriteFlags = "w" | "a" | "r+" | "x";

/** A transaction: the writes and name changes that land together on `commitTx`, or not at all. */
export type Txn = number;

/**
 * One front end's connection to the reader: paths are session-relative and canonical (`attached/<h>/<name>`,
 * `agent/…`, `""` for the root). The session is the channel's, set by the offscreen document and never by the
 * caller (Python's: once, to the run's, for the worker's life); a descriptor opened under one session answers EBADF under any other, and every call does while it is null.
 * Read descriptors and write descriptors share one number space, and `read`/`fstat` take either.
 */
export interface FilesChannel {
    /**
     * Where a model run writes and Python's working directory, absolute, valid after `setSession`: `/files/agent`
     * (ruling 86, which withdrew ruling 81's folder per model). The reader's to say, never a caller's.
     */
    readonly home?: string;
    /** The session this channel serves (a Python run's worker: the run's, set once), or null for none; `attemptTxn` joins every `openWrite` to that txn. */
    setSession(hash: string | null, opts?: { attemptTxn?: Txn }): void;
    stat(path: string, opts?: { txn?: Txn }): Promise<FileStat>;
    /** One page of a directory; `detail` adds {@link DirEntryDetail}, for the person's own file browser only. */
    opendir(path: string, opts: { cursor?: string; limit: number; txn?: Txn; detail?: boolean }): Promise<DirPage>;
    /** Open for reading: the descriptor pins the version it opened. */
    open(path: string, opts?: { txn?: Txn }): Promise<{ fd: number; size: number; version: string }>;
    /** Copy at most `length` (≤ 512 KiB) bytes from `position` into `dest`; 0 at the end. Through a writer, its pending part. */
    read(fd: number, position: number, length: number, dest: Uint8Array): Promise<number>;
    fstat(fd: number): Promise<FileStat>;
    close(fd: number): Promise<void>;
    /** The space this session's files have, for any path under `/files` that exists: {@link FsSpace}. */
    statfs(path: string): Promise<FsSpace>;
    begin(): Promise<Txn>;
    openWrite(path: string, flags: WriteFlags, txn: Txn): Promise<{ wfd: number; size: number }>;
    /** Write `bytes` (≤ 512 KiB) at `position`; past the end zero-fills. ENOSPC leaves the txn open. */
    write(wfd: number, position: number, bytes: Uint8Array): Promise<void>;
    truncate(wfd: number, length: number): Promise<void>;
    /** Seal the file inside its txn; it lands only with `commitTx`. */
    closeWrite(wfd: number): Promise<void>;
    /** `noReplace`: the commit is EEXIST when anything is at `to`. The person's rename only; no wire passes it. */
    rename(from: string, to: string, txn: Txn, opts?: { noReplace?: boolean }): Promise<void>;
    /**
     * Copy the file at `from` (in `agent/` or `attached/`) to `to` in `txn`, `x` refusing an existing one: the source's
     * stored bytes land as they are and never reach the caller, so a copy of a file holding a secret's value holds the
     * value. `ml.fs`'s copies only; Python copies through code, as its own reads and writes.
     */
    copyFile?(from: string, to: string, flags: "w" | "x", txn: Txn): Promise<void>;
    unlink(path: string, txn: Txn): Promise<void>;
    mkdir(path: string, txn: Txn): Promise<void>;
    rmdir(path: string, txn: Txn): Promise<void>;
    commitTx(txn: Txn): Promise<void>;
    abortTx(txn: Txn): Promise<void>;
    /** The channel's end (a kernel death, the worker gone): every descriptor closes and every open txn aborts. */
    dispose(): void;
    /** A new call starts on this channel (a Python cell; an exec has a channel of its own): what a refusal says the call
     *  had already deleted counts from here.
     *  @param caller the worker's own id for the code (run-delete-caller.ts), which a delete passes on. Absent: code the worker holds no step for. */
    callStart?(caller?: string): void;
    /** Open a cell's edit scope on this channel: every commit through it while open keeps what it replaces for the
     *  cell's diff (FILE_ATTACHMENTS.md, "A cell's edits as diffs"). Returns the scope's id. */
    cellOpen?(): string;
    /** Close a scope: its edits, read and masked, then its rows dropped, however the close ends; null when this channel
     *  did not open the scope under a session (it has no store, no session, or another channel opened it). */
    cellClose?(scope: string): Promise<import("../session/cell-edits").CellEdits | null>;
}

/** The chunk bound: no single read or write between the reader and a front end moves more than this. */
export const FILES_CHUNK = 512 * 1024;
