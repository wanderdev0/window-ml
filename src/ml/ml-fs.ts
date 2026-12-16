// ml-fs.ts — `ml.fs`: Node's `fs/promises`, with a session's files as its disk, over the reader's channel (FILE_ATTACHMENTS.md, "`ml.fs`: Node's `fs/promises`, with a session's files as its disk").

// Built inside the isolated world of a worker-built run (bundled by isolated-kit.ts), where every channel call goes to
// the worker (iso-channel.ts), which sends the read ops alone to the offscreen document's reader, its session the run's.
// This module only shapes what Node's callers expect: paths resolved lexically under one root, Node's argument forms,
// `Stats`, `Dirent`, `FileHandle`, and errors with Node's `code`, `syscall` and `path`. It decides nothing about access:
// the reader checks every path and the worker every op, so a script that reaches the channel without this module gets
// nothing more. To the model it is a file system with unusual permissions (FILE_ATTACHMENTS.md, "The principle"): a
// refusal of a file-system operation is the errno a file system gives, with the path; ERR_ML_FS_UNSUPPORTED is kept
// for a form of the JS binding this one lacks (a `*Sync` member, a callback, a write stream, an encoding). Every byte it reads was masked inside the reader's read (secret-mask.ts), text and binary alike.
// The writes go through the reader's write verbs, as a Python close does: a file opened for writing is one transaction,
// which lands at its close (`commitTx`) or not at all, so its commit meets the layout's EROFS, the quota, the reserved
// names and the splice there. Built with `writes` off (the binding's default until the red-team pass), every write
// member is EROFS without reaching the channel, and every node reads as read-only: `mode`, `access(W_OK)`, `chmod`.
// `mkdir`, `rm`, `rename` and the rest of the name changes are EROFS until they land.

import { quotedPath, statFsOf, type FsSpace } from "../python/files-reader";
import { FsCore, FileHandle } from "./ml-fs-handle";
import { nameMembers, COPYFILE_EXCL } from "./ml-fs-names";
import { codeError, unsupported, abortError, ML_FS_READ_MAX, nodeError, noCallback, encodingOf, decode, asNodeError, NodeError, DESC } from "./ml-fs-node";
export { ML_FS_READFILE_MAX, ML_FS_READ_MAX } from "./ml-fs-node";

/** The reader's read ops, which the worker forwards (iso-channel.ts) and the offscreen document serves (fs-serve.ts). */
export const FS_READ_OPS = ["stat", "opendir", "open", "read", "fstat", "close", "statfs"] as const;
/** One of the reader's read ops: the name an `ml.fs` channel request carries. */
export type FsReadOp = typeof FS_READ_OPS[number];

/**
 * The reader's write ops, as Python's mount uses them (files-reader.ts `FilesChannel`): a transaction, a file written in
 * it, a name changed in it (rename, unlink, mkdir, rmdir), a file copied in it, its commit. The worker forwards them only to a server built with writes on (iso-channel.ts `fsWrites`).
 */
export const FS_WRITE_OPS = ["begin", "openWrite", "write", "truncate", "closeWrite", "commitTx", "abortTx", "rename", "unlink", "mkdir", "rmdir", "copyFile"] as const;
/** One of the reader's write ops. */
export type FsWriteOp = typeof FS_WRITE_OPS[number];
/** Any op an `ml.fs` channel request may carry. */
export type FsOp = FsReadOp | FsWriteOp;

/** One channel call: resolves with the reader's answer, rejects with an `Error` whose `code` is the reader's. */
export type FsTransport = (op: FsOp, args: unknown[]) => Promise<unknown>;

/** The most entries a recursive `readdir` lists before it refuses: a bound on one call's work, far past any real tree. */
export const ML_FS_READDIR_MAX = 100_000;

/**
 * The roots under `/` a path may name (FILE_ATTACHMENTS.md, "The principle" and "`/shared/packages/`"): `files`, the
 * session's files, which the reader serves. Anything else under `/` is ENOENT. The packages lane adds `shared` here
 * when it serves it; `tests/ml-fs.test.mjs` holds the row that a root added leaves the existing roots' paths as they were.
 */
export const ML_FS_ROOTS: readonly string[] = Object.freeze(["files"]);

/** The working directory, where a relative path resolves: the agent's own folder, as in a Python cell. */
export const ML_FS_CWD = "/files/agent";

/** One directory page, as the reader pages them (ranged-reader.ts `DIR_PAGE_MAX`). */
const PAGE = 500;

/** Node's `fs.constants`, the access modes and the read-only open flag. */
const CONSTANTS = Object.freeze({ F_OK: 0, R_OK: 4, W_OK: 2, X_OK: 1, O_RDONLY: 0, COPYFILE_EXCL });

/** What `openWrite` starts a file as (files-reader.ts `WriteFlags`): empty, its old bytes, its old bytes if it exists, only if new. */
type ReaderFlag = "w" | "a" | "r+" | "x";

/** What a string open flag means: whether the handle reads and writes, the reader's flag, and whether writes append. */
interface FlagSpec { read: boolean; write: ReaderFlag | null; append: boolean }

/** Node's string open flags (`fs.constants` file open flags), each as the reader opens it; `s` (synchronous) changes nothing here. */
const FLAGS: Record<string, FlagSpec> = {};
for (const [names, read, write, append] of [
    ["r rs sr", true, null, false], ["r+ rs+ sr+", true, "r+", false],
    ["w", false, "w", false], ["wx xw", false, "x", false], ["w+", true, "w", false], ["wx+ xw+", true, "x", false],
    ["a as sa", false, "a", true], ["ax xa", false, "x", true], ["a+ as+ sa+", true, "a", true], ["ax+ xa+", true, "x", true],
] as Array<[string, boolean, ReaderFlag | null, boolean]>) for (const n of names.split(" ")) FLAGS[n] = Object.freeze({ read, write, append });

/** The members narrower than Node, each with the form that works (FILE_ATTACHMENTS.md, "Narrower than Node"). */
const UNSUPPORTED: Record<string, string> = {
    createWriteStream: "use open() with handle.write()",
    watch: "nothing watches the session's files", watchFile: "nothing watches the session's files", unwatchFile: "nothing watches the session's files",
    fchmod: "fs/promises has no fchmod",
};

/**
 * The members that set a file's mode or times, each by Node's syscall name: on a writable node they succeed and change
 * nothing (a file system without modes, as the Python mount's `os.chmod`, so `shutil.copy` works in both); on a
 * read-only one, EROFS.
 */
const NOOP_ATTR_OPS: Record<string, string> = { chmod: "chmod", utimes: "utime", lutimes: "lutime" };

/** The members that set a file's owner: EPERM, or EROFS on a read-only node. */
const OWNER_OPS: Record<string, string> = { chown: "chown", lchown: "lchown" };

/** The members that write through an open file: EROFS under Node's syscall name while writes are off. */
const FILE_WRITES: Record<string, string> = { writeFile: "open", appendFile: "open", truncate: "open" };

/** The name changes (ml-fs-names.ts), each by Node's syscall name: EROFS under it while writes are off. */
export const ML_FS_NAME_WRITES: Readonly<Record<string, string>> = Object.freeze({ mkdir: "mkdir", rmdir: "rmdir", rm: "rm", unlink: "unlink", rename: "rename", copyFile: "copyfile", cp: "cp", mkdtemp: "mkdtemp" });

/** A path as the caller gave it, checked as Node checks it. */
function pathArg(p: unknown): string {
    if (p instanceof Uint8Array) p = new TextDecoder().decode(p);
    if (typeof p !== "string") throw codeError("ERR_INVALID_ARG_TYPE", `The "path" argument must be of type string or an instance of Buffer or URL. Received ${p === null ? "null" : typeof p}`, TypeError);
    if (p.includes("\0")) throw codeError("ERR_INVALID_ARG_VALUE", "The argument 'path' must be a string, Uint8Array, or URL without null bytes.", TypeError);
    return p;
}

/** Where a path lands: `/` itself, a path under one of the roots, or nothing (ENOENT, whatever else the caller hoped for). */
export type FsTarget =
    | { root: "/"; rel: ""; dirOnly: boolean }
    | { root: string; rel: string; dirOnly: boolean }
    | { root: null; rel: ""; dirOnly: boolean };

/**
 * Resolve a path as a file system does: relative against the working directory (`/files/agent`), `.` and empty segments
 * dropped, `..` lexically and stopping at `/`. An absolute path names a root's contents only when its first segment is
 * one of `roots` exactly: `/x`, `/filesx` and `/etc/passwd` name nothing, nor does the empty path.
 * @param p the path as given
 * @param roots the roots `/` holds (the seam: {@link ML_FS_ROOTS})
 * @returns the root (`"/"` for `/` itself, null for nothing), the path under it, and whether it ended in a slash (which a
 *   file does not satisfy)
 */
export function resolveFsPath(p: string, roots: readonly string[] = ML_FS_ROOTS): FsTarget {
    // An empty path names nothing, as Node's (ENOENT): it is not the working directory.
    if (p === "") return { root: null, rel: "", dirOnly: false };
    const segs: string[] = [];
    for (const s of (p.startsWith("/") ? p : `${ML_FS_CWD}/${p}`).split("/")) {
        if (s === "" || s === ".") continue;
        if (s === "..") segs.pop(); else segs.push(s);
    }
    const dirOnly = /\/\.?$/.test(p) && p !== "/";
    if (!segs.length) return { root: "/", rel: "", dirOnly };
    const [top, ...rest] = segs;
    if (!roots.includes(top)) return { root: null, rel: "", dirOnly };
    return { root: top, rel: rest.join("/"), dirOnly };
}

/** The flags an open names, as Node checks them: a string Node knows, or 0 (`O_RDONLY`). */
function flagSpec(flags: unknown): FlagSpec {
    if (flags === undefined || flags === null || flags === 0) return FLAGS.r;
    if (typeof flags === "number") throw unsupported("a numeric open flag", "use a string flag: 'r', 'r+', 'w', 'wx', 'a', or one with '+'");
    const f = typeof flags === "string" ? FLAGS[flags] : undefined;
    if (!f) throw codeError("ERR_INVALID_ARG_VALUE", `The argument 'flags' is invalid. Received ${typeof flags === "string" ? quotedPath(flags) : String(flags)}`, TypeError);
    return f;
}

/** What the reader says a path is (files-reader.ts `FileStat`). */
export interface ReaderStat { kind: "file" | "dir"; size: number; mtimeMs: number; birthtimeMs: number; hidden?: boolean; readonly?: boolean }

/** Node's `Stats`, with the fields the reader knows; one it cannot answer (`ino`, `uid`, `atimeMs`, …) is absent, never zero. */
export class Stats {
    /** The type bits and the permissions a write meets: 0o644/0o755 where code writes, 0o444/0o555 where it cannot. */
    mode: number;
    size: number; mtimeMs: number; birthtimeMs: number; mtime: Date; birthtime: Date;
    readonly #dir: boolean;
    constructor(s: ReaderStat, readonly: boolean) {
        this.#dir = s.kind === "dir";
        this.mode = (this.#dir ? 0o40000 | (readonly ? 0o555 : 0o755) : 0o100000 | (readonly ? 0o444 : 0o644));
        this.size = s.size; this.mtimeMs = s.mtimeMs; this.birthtimeMs = s.birthtimeMs;
        this.mtime = new Date(s.mtimeMs); this.birthtime = new Date(s.birthtimeMs);
    }
    isFile(): boolean { return !this.#dir; }
    isDirectory(): boolean { return this.#dir; }
    isSymbolicLink(): boolean { return false; }
    isBlockDevice(): boolean { return false; }
    isCharacterDevice(): boolean { return false; }
    isFIFO(): boolean { return false; }
    isSocket(): boolean { return false; }
}

/** Node's `Dirent`: a name, the directory it was listed under as the caller wrote it, and its kind. */
export class Dirent {
    name: string; parentPath: string; path: string;
    readonly #dir: boolean;
    constructor(name: string, parentPath: string, dir: boolean) { this.name = name; this.parentPath = parentPath; this.path = parentPath; this.#dir = dir; }
    isFile(): boolean { return !this.#dir; }
    isDirectory(): boolean { return this.#dir; }
    isSymbolicLink(): boolean { return false; }
    isBlockDevice(): boolean { return false; }
    isCharacterDevice(): boolean { return false; }
    isFIFO(): boolean { return false; }
    isSocket(): boolean { return false; }
}

/** A path joined as Node's `path.join` joins a listed name onto the directory the caller named. */
const joinPath = (dir: string, name: string) => (dir.endsWith("/") ? dir + name : `${dir}/${name}`);

/**
 * Make `ml.fs` over a channel.
 * @param call the channel to the reader, through the worker
 * @param opts `writes`: whether the write members reach the channel (the worker decides too: iso-channel.ts `fsWrites`);
 *   off, every write member is EROFS and every node reads as read-only
 * @returns the `fs/promises` object, frozen, with `promises` itself and every narrower member refusing by name
 */
export function mlFs(call: FsTransport, opts: { writes?: boolean } = {}): Record<string, unknown> {
    const writes = opts.writes === true;
    /** Whether a node is read-only to this `ml.fs`: every node while writes are off, else the reader's word. */
    const roOf = (s: ReaderStat): boolean => !writes || s.readonly === true;
    /** Node's `Stats` for a node, its mode as this `ml.fs` writes. */
    const statsOf = (s: ReaderStat): Stats => new Stats(s, roOf(s));
    /** Handles open for writing, each with its transaction's abort: a failed `writeFile` discards what it wrote. */
    const aborters = new WeakMap<object, () => Promise<void>>();

    /** A reader op for a call that names `path`, its failure as Node's error for `syscall`. */
    const ask = async <T>(op: FsOp, args: unknown[], syscall: string, path?: string): Promise<T> => {
        try { return await call(op, args) as T; } catch (e) { throw asNodeError(e, syscall, path); }
    };
    /** What this `ml.fs`'s handles ask of it. */
    const core: FsCore = { call, ask, statsOf, aborters };

    /**
     * The reader's path for `given`, or null for `/` itself; a path under no root is ENOENT for `syscall`, the same
     * answer a missing file gets. Only `files` is served today: a root the packages lane adds is served here too.
     */
    const locate = (given: string, syscall: string): { rel: string | null; dirOnly: boolean } => {
        const t = resolveFsPath(given);
        if (t.root === "/") return { rel: null, dirOnly: t.dirOnly };
        if (t.root !== "files") throw nodeError("ENOENT", syscall, given);
        return { rel: t.rel, dirOnly: t.dirOnly };
    };

    /** `/` itself: a read-only folder holding the roots, its times those of `/files`. */
    const topStat = async (syscall: string, given: string): Promise<ReaderStat> =>
        ({ ...(await ask<ReaderStat>("stat", [""], syscall, given)), kind: "dir", size: 0, readonly: true });

    /** stat one resolved path; a trailing slash on a file is ENOTDIR, as Node's. */
    const statOf = async (given: string, syscall: string): Promise<ReaderStat> => {
        const { rel, dirOnly } = locate(given, syscall);
        const s = rel === null ? await topStat(syscall, given) : await ask<ReaderStat>("stat", [rel], syscall, given);
        if (dirOnly && s.kind !== "dir") throw nodeError("ENOTDIR", syscall, given);
        return s;
    };

    /** The code a call rejected with, or null when it resolved; a failure with no file-system code is thrown on. */
    const codeOf = async (p: Promise<unknown>): Promise<string | null> => {
        try { await p; return null; } catch (e) {
            const c = (e as NodeError)?.code;
            if (typeof c === "string" && c in DESC) return c;
            throw e;
        }
    };

    /**
     * What making a link at `given` answers on a file system that has none: EEXIST when something is there, the parent's
     * error when it is missing or a file, EROFS in a read-only folder, else EPERM (as the Python mount answers a link).
     */
    const linkRefusal = async (given: string, syscall: string): Promise<string> => {
        const here = await codeOf(statOf(given, syscall));
        if (here === null) return "EEXIST";
        const t = resolveFsPath(given);
        if (t.root === null) return "ENOENT";
        const parent = t.root === "/" || !t.rel ? "/" : `/${t.root}/${t.rel.split("/").slice(0, -1).join("/")}`;
        let ps: ReaderStat;
        try { ps = await statOf(parent, syscall); } catch (e) {
            const c = (e as NodeError)?.code;
            if (typeof c === "string" && c in DESC) return c;
            throw e;
        }
        if (ps.kind !== "dir") return "ENOTDIR";
        return roOf(ps) ? "EROFS" : "EPERM";
    };

    /** Every entry of one directory, page by page; `null` is `/` itself, which lists the roots. */
    const listAll = async (rel: string | null, given: string): Promise<Array<{ name: string } & ReaderStat>> => {
        if (rel === null) return [{ name: "files", ...(await ask<ReaderStat>("stat", [""], "scandir", given)) }];
        const out: Array<{ name: string } & ReaderStat> = [];
        let cursor: string | undefined;
        do {
            const page = await ask<{ entries: Array<{ name: string } & ReaderStat>; next?: string }>("opendir", [rel, { limit: PAGE, ...(cursor ? { cursor } : {}) }], "scandir", given);
            out.push(...page.entries);
            if (out.length > ML_FS_READDIR_MAX) throw codeError("ERR_ML_FS_TOO_MANY", `ml.fs: more than ${ML_FS_READDIR_MAX.toLocaleString("en-US")} entries under ${quotedPath(given)}; list a smaller folder, or page it with opendir().`);
            cursor = page.next;
        } while (cursor);
        return out;
    };

    /** Node's `Dir`, paging the reader's listing; `rel` null is `/`, whose few roots are one page. */
    class Dir {
        readonly path: string;
        #rel: string | null; #page: Array<{ name: string } & ReaderStat> = []; #next: string | undefined; #started = false; #closed = false;
        constructor(given: string, rel: string | null) { this.path = given; this.#rel = rel; }
        async read(): Promise<Dirent | null> {
            if (this.#closed) throw codeError("ERR_DIR_CLOSED", "Directory handle was closed");
            if (this.#rel === null && !this.#started) { this.#page = await listAll(null, this.path); this.#started = true; }
            while (!this.#page.length && (!this.#started || this.#next)) {
                const page = await ask<{ entries: Array<{ name: string } & ReaderStat>; next?: string }>("opendir", [this.#rel, { limit: PAGE, ...(this.#next ? { cursor: this.#next } : {}) }], "opendir", this.path);
                this.#started = true; this.#page = page.entries; this.#next = page.next;
            }
            const e = this.#page.shift();
            return e ? new Dirent(e.name, this.path, e.kind === "dir") : null;
        }
        async close(): Promise<void> {
            if (this.#closed) throw codeError("ERR_DIR_CLOSED", "Directory handle was closed");
            this.#closed = true;
        }
        async *[Symbol.asyncIterator](): AsyncGenerator<Dirent> {
            try { for (let e = await this.read(); e; e = await this.read()) yield e; } finally { if (!this.#closed) await this.close(); }
        }
    }

    /**
     * Open as Node's `open` does: for reading, or with a flag that writes (`w`, `a`, `r+`, `wx`, …), its own transaction
     * on the reader, which lands at the handle's close. While writes are off, a flag that writes is EROFS.
     */
    async function open(path: unknown, flags: unknown = "r"): Promise<FileHandle> {
        const given = pathArg(path);
        const spec = flagSpec(flags);
        if (spec.write) {
            if (!writes) throw nodeError("EROFS", "open", given);
            const { rel } = locate(given, "open");
            if (rel === null) throw nodeError("EISDIR", "open", given);
            // A trailing slash names a folder: a file there is ENOTDIR, anything else is EISDIR, as Node's.
            if (resolveFsPath(given).dirOnly) throw nodeError((await codeOf(statOf(given, "open"))) === "ENOTDIR" ? "ENOTDIR" : "EISDIR", "open", given);
            const txn = await ask<number>("begin", [], "open", given);
            let o: { wfd: number; size: number };
            try { o = await ask<{ wfd: number; size: number }>("openWrite", [rel, spec.write, txn], "open", given); } catch (e) {
                await call("abortTx", [txn]).catch(() => undefined);
                // A folder is EISDIR before it is read-only, as Linux checks (`/files/agent`, `/files/attached`).
                if ((e as NodeError)?.code === "EROFS" && (await statOf(given, "open").catch(() => null))?.kind === "dir") throw nodeError("EISDIR", "open", given);
                throw e;
            }
            return new FileHandle(core, o.wfd, o.size, false, { txn, given, read: spec.read, append: spec.append });
        }
        const { rel, dirOnly } = locate(given, "open");
        // `/` opens as a folder does; reading it is EISDIR.
        if (rel === null) return new FileHandle(core, -1, 0, true);
        let o: { fd: number; size: number };
        try { o = await call("open", [rel]) as { fd: number; size: number }; } catch (e) {
            // A folder opens, as Node's does; reading it is EISDIR.
            if ((e as { code?: unknown })?.code === "EISDIR") return new FileHandle(core, -1, 0, true);
            throw asNodeError(e, "open", given);
        }
        if (dirOnly) { await call("close", [o.fd]).catch(() => undefined); throw nodeError("ENOTDIR", "open", given); }
        return new FileHandle(core, o.fd, o.size, false);
    }

    /**
     * Write `data` to `file` (a path, or a handle, which writes from its position) through one open with `flag`: the
     * file lands whole at the close, or, on an error or an abort, is as it was.
     */
    async function writeThrough(file: unknown, data: unknown, options: unknown, flag: string): Promise<void> {
        if (file instanceof FileHandle) return file.writeFile(data, options);
        const o = (typeof options === "string" ? { encoding: options } : options ?? {}) as { flag?: unknown; signal?: AbortSignal };
        const given = pathArg(file);
        encodingOf((o as { encoding?: unknown }).encoding);
        if (o.signal?.aborted) throw abortError();
        const h = await open(given, o.flag ?? flag);
        try { await h.writeFile(data, options); } catch (e) {
            await aborters.get(h)?.();
            throw e;
        }
        await h.close();
    }

    /** The EventEmitter and stream members a ReadStream has and this one does not: each refuses by name. */
    const STREAM_NOT = ["on", "once", "off", "addListener", "removeListener", "removeAllListeners", "emit", "pipe", "unpipe", "read", "pause", "resume", "setEncoding", "wrap"];

    /**
     * Node's `createReadStream`, narrower: an async iterable of chunks (`for await (const chunk of stream)`), read from
     * `start` to `end` inclusive in chunks of `highWaterMark` (default 64 KiB, at most one reader chunk), decoded when
     * `encoding` is given. No EventEmitter and no `pipe`: those throw ERR_ML_FS_UNSUPPORTED. It opens at the first chunk,
     * as Node's opens after it returns, so an error (ENOENT) is thrown by the iteration; it closes at the end or a `break`.
     */
    function createReadStream(path: unknown, options?: unknown): Record<string, unknown> {
        const given = pathArg(path);
        const o = (typeof options === "string" ? { encoding: options } : options ?? {}) as { start?: number; end?: number; encoding?: unknown; highWaterMark?: number; flags?: unknown };
        const enc = encodingOf(o.encoding);
        if (o.flags !== undefined && o.flags !== "r") throw nodeError("EROFS", "open", given);
        const start = o.start ?? 0, end = o.end ?? Infinity;
        if (!Number.isSafeInteger(start) || start < 0) throw codeError("ERR_OUT_OF_RANGE", `The value of "start" is out of range. It must be >= 0 && <= 9007199254740991. Received ${start}`, RangeError);
        if (end !== Infinity && (!Number.isSafeInteger(end) || end < start)) throw codeError("ERR_OUT_OF_RANGE", `The value of "end" is out of range. It must be >= ${start} && <= 9007199254740991. Received ${end}`, RangeError);
        const hwm = Math.max(1, Math.min(o.highWaterMark ?? 64 * 1024, ML_FS_READ_MAX));
        let handle: FileHandle | null = null, done = false, read = 0;
        const stream: Record<string, unknown> = { path: given, get bytesRead() { return read; } };
        const finish = async () => { done = true; const h = handle; handle = null; await h?.close(); };
        stream[Symbol.asyncIterator as unknown as string] = async function* () {
            const td = enc === "utf8" || enc === "utf-8" ? new TextDecoder("utf-8", { ignoreBOM: true }) : null;
            try {
                if (done) return;
                handle = await open(given);
                for (let pos = start; pos <= end && !done;) {
                    const want = Math.min(hwm, end === Infinity ? hwm : end - pos + 1);
                    const { bytesRead, buffer } = await handle.read(new Uint8Array(want), 0, want, pos);
                    if (!bytesRead) break;
                    pos += bytesRead;
                    read += bytesRead;
                    const b = buffer.subarray(0, bytesRead);
                    yield enc ? (td ? td.decode(b, { stream: true }) : decode(b, enc)) : b;
                }
                const tail = td?.decode() ?? "";
                if (tail) yield tail;
            } finally { await finish(); }
        };
        stream.close = stream.destroy = () => { void finish(); };
        for (const k of STREAM_NOT) stream[k] = () => { throw unsupported(`a ReadStream's ${k}()`, "iterate it: for await (const chunk of ml.fs.createReadStream(path))"); };
        return Object.freeze(stream);
    }

    const members: Record<string, (...a: any[]) => Promise<unknown>> = {
        async readFile(path: unknown, options?: unknown) {
            const enc = encodingOf(options);
            const flag = options && typeof options === "object" ? (options as { flag?: unknown }).flag : undefined;
            const given = pathArg(path);
            const h = await open(given, flag ?? "r");
            try {
                if (h.fd < 0) throw nodeError("EISDIR", "read", given);
                const b = await h.readFile(options && typeof options === "object" ? { signal: (options as { signal?: AbortSignal }).signal } : undefined) as Uint8Array;
                return enc ? decode(b, enc) : b;
            } finally { await h.close(); }
        },
        async readdir(path: unknown, options?: unknown) {
            const given = pathArg(path);
            const o = (typeof options === "string" ? { encoding: options } : options ?? {}) as { withFileTypes?: boolean; recursive?: boolean; encoding?: unknown };
            if (o.encoding !== undefined && o.encoding !== null && o.encoding !== "buffer") encodingOf(o.encoding);
            const { rel } = locate(given, "scandir");
            const s = await statOf(given, "scandir");
            if (s.kind !== "dir") throw nodeError("ENOTDIR", "scandir", given);
            const out: Array<string | Dirent> = [];
            const walk = async (r: string | null, shown: string, prefix: string) => {
                for (const e of await listAll(r, given)) {
                    const isDir = e.kind === "dir";
                    out.push(o.withFileTypes ? new Dirent(e.name, shown, isDir) : prefix + e.name);
                    if (out.length > ML_FS_READDIR_MAX) throw codeError("ERR_ML_FS_TOO_MANY", `ml.fs: more than ${ML_FS_READDIR_MAX.toLocaleString("en-US")} entries under ${quotedPath(given)}; list a smaller folder, or page it with opendir().`);
                    // Under `/`, the one root listed (`files`) is the reader's own root, "".
                    if (o.recursive && isDir) await walk(r === null ? "" : r ? `${r}/${e.name}` : e.name, joinPath(shown, e.name), `${prefix}${e.name}/`);
                }
            };
            await walk(rel, given, "");
            return out;
        },
        async opendir(path: unknown) {
            const given = pathArg(path);
            const { rel } = locate(given, "opendir");
            const s = await statOf(given, "opendir");
            if (s.kind !== "dir") throw nodeError("ENOTDIR", "opendir", given);
            return new Dir(given, rel);
        },
        async stat(path: unknown) { const given = pathArg(path); return statsOf(await statOf(given, "stat")); },
        async lstat(path: unknown) { const given = pathArg(path); return statsOf(await statOf(given, "lstat")); },
        // The space this session's files have (FILE_ATTACHMENTS.md, "Space and mounts"): Node's `StatFs` in blocks of one
        // byte, the same figures for every path under /files, read live. A path that does not exist is ENOENT, as stat.
        async statfs(path: unknown, options?: unknown) {
            const given = pathArg(path);
            const { rel } = locate(given, "statfs");
            await statOf(given, "statfs");
            const f = statFsOf(await ask<FsSpace>("statfs", [rel ?? ""], "statfs", given));
            const big = !!options && typeof options === "object" && (options as { bigint?: unknown }).bigint === true;
            const out: Record<string, number | bigint> = {};
            // Node's fields in Node's order; `frsize` is `bsize`, as on Linux.
            const g = { ...f, frsize: f.bsize };
            for (const k of ["type", "bsize", "frsize", "blocks", "bfree", "bavail", "files", "ffree"] as const) out[k] = big ? BigInt(g[k]) : g[k];
            return out;
        },
        async access(path: unknown, mode: unknown = CONSTANTS.F_OK) {
            const given = pathArg(path);
            const s = await statOf(given, "access");
            const m = typeof mode === "number" ? mode : 0;
            if (m & CONSTANTS.W_OK && roOf(s)) throw nodeError("EROFS", "access", given);
            if (m & CONSTANTS.X_OK && s.kind !== "dir") throw nodeError("EACCES", "access", given);
        },
        async realpath(path: unknown) {
            const given = pathArg(path);
            const { rel } = locate(given, "realpath");
            await statOf(given, "realpath");
            return rel === null ? "/" : rel ? `/files/${rel}` : "/files";
        },
        /** A file system with no links: an existing path is not one (EINVAL, as Node's on a regular file). */
        async readlink(path: unknown) {
            const given = pathArg(path);
            await statOf(given, "readlink");
            throw nodeError("EINVAL", "readlink", given);
        },
        async symlink(target: unknown, path: unknown) {
            const t = pathArg(target), given = pathArg(path);
            throw nodeError(await linkRefusal(given, "symlink"), "symlink", t, given);
        },
        async link(existing: unknown, path: unknown) {
            const from = pathArg(existing), given = pathArg(path);
            const there = await codeOf(statOf(from, "link"));
            throw nodeError(there ?? await linkRefusal(given, "link"), "link", from, given);
        },
        open: (path: unknown, flags?: unknown) => open(path, flags),
        writeFile: (file: unknown, data: unknown, options?: unknown) => writeThrough(file, data, options, "w"),
        appendFile: (file: unknown, data: unknown, options?: unknown) => writeThrough(file, data, options, "a"),
        /** `len` bytes of the file at `path` (0 by default), cut or zero-filled, landing at once. */
        async truncate(path: unknown, len?: unknown) {
            const h = await open(pathArg(path), "r+");
            try { await h.truncate(len); } catch (e) { await aborters.get(h)?.(); throw e; }
            await h.close();
        },
    };
    // A mode or times: nothing to change on a writable node, EROFS on a read-only one. An owner: EPERM, or EROFS on a
    // read-only node. A missing path is ENOENT first, as Node's.
    for (const [name, syscall] of Object.entries(NOOP_ATTR_OPS))
        members[name] = async (path: unknown) => {
            const given = pathArg(path);
            if (roOf(await statOf(given, syscall))) throw nodeError("EROFS", syscall, given);
        };
    for (const [name, syscall] of Object.entries(OWNER_OPS))
        members[name] = async (path: unknown) => {
            const given = pathArg(path);
            const s = await statOf(given, syscall);
            throw nodeError(roOf(s) ? "EROFS" : "EPERM", syscall, given);
        };
    // While writes are off, a file write is EROFS before anything is opened, as before the write side; a name change is
    // EROFS until it lands.
    const erofs = (syscall: string) => async (path: unknown) => { throw nodeError("EROFS", syscall, typeof path === "string" ? path : undefined); };
    if (!writes) for (const [name, syscall] of Object.entries(FILE_WRITES)) members[name] = erofs(syscall);
    if (writes) Object.assign(members, nameMembers({ call, ask, locate, listAll, pathArg }));
    else for (const [name, syscall] of Object.entries(ML_FS_NAME_WRITES)) members[name] = erofs(syscall);

    const fs: Record<string, unknown> = {};
    for (const [name, fn] of Object.entries(members)) {
        // Not async: a callback form is refused at the call, before any promise exists.
        fs[name] = (...args: unknown[]) => { noCallback(name, args); return fn(...args); };
    }
    for (const [name, instead] of Object.entries(UNSUPPORTED)) fs[name] = () => { throw unsupported(`ml.fs.${name}`, instead); };
    fs.createReadStream = (path: unknown, options?: unknown) => { noCallback("createReadStream", [path, options]); return createReadStream(path, options); };
    fs.constants = CONSTANTS;
    const proxy: Record<string, unknown> = new Proxy(Object.freeze(fs), {
        get(t, k) {
            if (k === "promises") return proxy;
            if (typeof k === "string" && k.endsWith("Sync")) return () => { throw unsupported(`ml.fs.${k}`, `use await ml.fs.${k.slice(0, -4)}(…)`); };
            return Reflect.get(t, k);
        },
        set() { return false; },
        defineProperty() { return false; },
        deleteProperty() { return false; },
    });
    return proxy;
}
