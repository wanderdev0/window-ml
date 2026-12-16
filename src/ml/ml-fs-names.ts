// ml-fs-names.ts — `ml.fs`'s name changes (mkdir, rmdir, rm, unlink, rename, copyFile, cp, mkdtemp): each call one transaction on the reader, which lands whole or not at all, as the Python mount's are.

import type { FsTransport, FsOp, ReaderStat } from "./ml-fs";
import { nodeError, codeError, unsupported, ML_FS_READ_MAX, DESC, type NodeError } from "./ml-fs-node";

/** What the name changes ask of their `ml.fs`: the channel, and the binding's own path and listing helpers. */
export interface NameCore {
    call: FsTransport;
    ask: <T>(op: FsOp, args: unknown[], syscall: string, path?: string) => Promise<T>;
    /** The reader's path for a given path, null for `/` itself; a path under no root is ENOENT. */
    locate: (given: string, syscall: string) => { rel: string | null; dirOnly: boolean };
    /** Every entry of one folder (the reader's path). */
    listAll: (rel: string | null, given: string) => Promise<Array<{ name: string } & ReaderStat>>;
    /** The path as given, checked as Node checks it. */
    pathArg: (p: unknown) => string;
}

/** `copyFile`'s mode bit that refuses an existing destination (Node's `fs.constants.COPYFILE_EXCL`). */
export const COPYFILE_EXCL = 1;

/** The characters `mkdtemp` appends, six of them, as Node's. */
const TEMP_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

/** How many names `mkdtemp` tries before it gives up on EEXIST. */
const TEMP_TRIES = 8;

/**
 * The name-change members over `x`, each its own transaction: `begin`, the changes, `commitTx`; any failure aborts it,
 * so nothing of a failed call lands.
 * @param x the binding's channel and helpers
 */
export function nameMembers(x: NameCore): Record<string, (...a: any[]) => Promise<unknown>> {
    const { call, ask, locate, listAll, pathArg } = x;

    /** Run `body` in one transaction, committed at its end and aborted on any failure. */
    const inTxn = async <T>(syscall: string, given: string, body: (txn: number) => Promise<T>): Promise<T> => {
        const txn = await ask<number>("begin", [], syscall, given);
        try {
            const out = await body(txn);
            await ask("commitTx", [txn], syscall, given);
            return out;
        } catch (e) {
            await call("abortTx", [txn]).catch(() => undefined);
            throw e;
        }
    };

    /** The node at a reader path, or null when there is none; any other failure is thrown as Node's error. */
    const nodeAt = async (rel: string, syscall: string, given: string): Promise<ReaderStat | null> => {
        try { return await ask<ReaderStat>("stat", [rel], syscall, given); } catch (e) {
            const c = (e as NodeError)?.code;
            if (c === "ENOENT" || c === "ENOTDIR") return null;
            throw e;
        }
    };

    /** The reader path for a write: `/` itself has none, and is `code` (EEXIST for mkdir, EROFS for a removal). */
    const relOf = (given: string, syscall: string, code: string): string => {
        const { rel } = locate(given, syscall);
        if (rel === null) throw nodeError(code, syscall, given);
        return rel;
    };

    /** `/files/<rel>`, the path a member reports for a reader path. */
    const shown = (rel: string): string => `/files/${rel}`;

    /**
     * Queue the folders missing on the way to `rel` (itself included), outermost first; `made` holds the ones this
     * transaction already queued. A file on the way is ENOTDIR; `rel` itself a file is EEXIST.
     * @returns the first folder queued, or undefined when all were there
     */
    const mkdirs = async (txn: number, rel: string, syscall: string, given: string, made: Set<string>): Promise<string | undefined> => {
        const segs = rel.split("/").filter(Boolean);
        let first: string | undefined;
        let missing = false;
        for (let i = 1; i <= segs.length; i++) {
            const p = segs.slice(0, i).join("/");
            if (!missing && !made.has(p)) {
                const n = await nodeAt(p, syscall, given);
                if (n?.kind === "dir") continue;
                if (n) throw nodeError(i === segs.length ? "EEXIST" : "ENOTDIR", syscall, given);
                missing = true;
            }
            if (made.has(p)) continue;
            await ask("mkdir", [p, txn], syscall, given);
            made.add(p);
            first ??= shown(p);
        }
        return first;
    };

    /** Queue the removal of the tree at `rel`: its files unlinked and folders removed, deepest first. */
    const removeTree = async (txn: number, rel: string, syscall: string, given: string): Promise<void> => {
        for (const e of await listAll(rel, given)) {
            const p = `${rel}/${e.name}`;
            if (e.kind === "dir") await removeTree(txn, p, syscall, given);
            else await ask("unlink", [p, txn], syscall, given);
        }
        await ask("rmdir", [rel, txn], syscall, given);
    };

    /**
     * Queue a copy of the file at `from` to `to` with the reader's write flag: read chunk by chunk and written as read,
     * so the copy holds what code reads there (FILE_ATTACHMENTS.md, "Writes"). An error names the source, as Node's.
     */
    const copyOne = async (txn: number, from: string, to: string, flag: "w" | "x", syscall: string, given: string): Promise<void> => {
        const o = await ask<{ fd: number; size: number }>("open", [from], syscall, given);
        try {
            const w = await ask<{ wfd: number }>("openWrite", [to, flag, txn], syscall, given);
            for (let pos = 0; ;) {
                const r = await ask<{ n: number; b64: string }>("read", [o.fd, pos, ML_FS_READ_MAX], syscall, given);
                if (!r.n) break;
                await ask("write", [w.wfd, pos, r.b64], syscall, given);
                pos += r.n;
            }
            await ask("closeWrite", [w.wfd], syscall, given);
        } finally { await call("close", [o.fd]).catch(() => undefined); }
    };

    /** Node's `cp` error: a code of its own and a message naming the paths. */
    const cpError = (code: string, what: string) => codeError(code, `${what}`);

    const members: Record<string, (...a: any[]) => Promise<unknown>> = {
        /** A folder; with `recursive`, every missing folder on the way, resolving to the first one made. */
        async mkdir(path: unknown, options?: unknown) {
            const given = pathArg(path);
            const recursive = !!(options && typeof options === "object" && (options as { recursive?: unknown }).recursive);
            const rel = relOf(given, "mkdir", "EEXIST");
            if (!recursive) { await inTxn("mkdir", given, (txn) => ask("mkdir", [rel, txn], "mkdir", given)); return undefined; }
            if (!rel) return undefined;
            return inTxn("mkdir", given, (txn) => mkdirs(txn, rel, "mkdir", given, new Set()));
        },
        /** An empty folder; with `recursive`, a folder and everything under it. */
        async rmdir(path: unknown, options?: unknown) {
            const given = pathArg(path);
            const rel = relOf(given, "rmdir", "EROFS");
            if (options && typeof options === "object" && (options as { recursive?: unknown }).recursive) {
                const n = await nodeAt(rel, "rmdir", given);
                if (!n) throw nodeError("ENOENT", "rmdir", given);
                if (n.kind !== "dir") throw nodeError("ENOTDIR", "rmdir", given);
                return void await inTxn("rmdir", given, (txn) => removeTree(txn, rel, "rmdir", given));
            }
            await inTxn("rmdir", given, (txn) => ask("rmdir", [rel, txn], "rmdir", given));
        },
        /** A file. */
        async unlink(path: unknown) {
            const given = pathArg(path);
            const rel = relOf(given, "unlink", "EISDIR");
            await inTxn("unlink", given, (txn) => ask("unlink", [rel, txn], "unlink", given));
        },
        /** A file, or with `recursive` a folder and all under it; with `force` a missing path is no error. One transaction. */
        async rm(path: unknown, options?: unknown) {
            const given = pathArg(path);
            const o = (options && typeof options === "object" ? options : {}) as { recursive?: unknown; force?: unknown };
            const rel = relOf(given, "rm", "EROFS");
            const n = await nodeAt(rel, "lstat", given);
            if (!n) { if (o.force) return; throw nodeError("ENOENT", "lstat", given); }
            if (n.kind === "dir") {
                if (!o.recursive) throw codeError("ERR_FS_EISDIR", `Path is a directory: rm returned EISDIR (is a directory) ${given}`);
                return void await inTxn("rm", given, (txn) => removeTree(txn, rel, "rm", given));
            }
            await inTxn("rm", given, (txn) => ask("unlink", [rel, txn], "rm", given));
        },
        /** A new name for a file or a folder (with all under it), within the session's files. */
        async rename(from: unknown, to: unknown) {
            const a = pathArg(from), b = pathArg(to);
            const ra = relOf(a, "rename", "EBUSY"), rb = relOf(b, "rename", "EBUSY");
            try { await inTxn("rename", a, (txn) => call("rename", [ra, rb, txn])); } catch (e) {
                const c = (e as NodeError)?.code;
                if (typeof c === "string" && c in DESC) throw nodeError(c, "rename", a, b);
                throw e;
            }
        },
        /** A copy of a file; `COPYFILE_EXCL` in `mode` refuses an existing destination. */
        async copyFile(src: unknown, dest: unknown, mode?: unknown) {
            const a = pathArg(src), b = pathArg(dest);
            const ra = relOf(a, "copyfile", "EISDIR"), rb = relOf(b, "copyfile", "EISDIR");
            const excl = typeof mode === "number" && (mode & COPYFILE_EXCL) !== 0;
            try { await inTxn("copyfile", a, (txn) => copyOne(txn, ra, rb, excl ? "x" : "w", "copyfile", a)); } catch (e) {
                const c = (e as NodeError)?.code;
                if (typeof c === "string" && c in DESC) throw nodeError(c, "copyfile", a, b);
                throw e;
            }
        },
        /**
         * A copy of a file or (with `recursive`) a folder, as Node's `cp`: `src` a path in the session's files, `dest`
         * under `/files/agent/`, the folders on the way made. One transaction. `filter` is not supported, nor a
         * `@tool:` pointer as `src` (deferred).
         */
        async cp(src: unknown, dest: unknown, options?: unknown) {
            if (typeof src === "string" && src.startsWith("@tool:")) throw unsupported("ml.fs.cp from a @tool: pointer", "read it in the script and write it with writeFile");
            if (src !== null && typeof src === "object" && !(src instanceof Uint8Array)) throw unsupported("ml.fs.cp from a value", "write it with writeFile");
            const a = pathArg(src), b = pathArg(dest);
            const o = (options && typeof options === "object" ? options : {}) as { recursive?: unknown; force?: unknown; errorOnExist?: unknown; filter?: unknown };
            if (o.filter !== undefined) throw unsupported("ml.fs.cp's filter", "list the folder and copy what you keep");
            const force = o.force === undefined ? true : !!o.force;
            const ra = relOf(a, "cp", "EISDIR"), rb = relOf(b, "cp", "EROFS");
            const sn = await nodeAt(ra, "lstat", a);
            if (!sn) throw nodeError("ENOENT", "lstat", a);
            if (ra === rb) throw cpError("ERR_FS_CP_EINVAL", `Invalid src or dest: cp returned EINVAL (src and dest cannot be the same) ${b}`);
            const dn = await nodeAt(rb, "stat", b);
            if (sn.kind === "dir") {
                if (!o.recursive) throw cpError("ERR_FS_EISDIR", `Recursive option is required to copy a directory: cp returned EISDIR (${a} is a directory (not copied)) ${a}`);
                if (rb.startsWith(`${ra}/`)) throw cpError("ERR_FS_CP_EINVAL", `Invalid src or dest: cp returned EINVAL (cannot copy ${a} to a subdirectory of self ${b}) ${b}`);
                if (dn && dn.kind !== "dir") throw cpError("ERR_FS_CP_DIR_TO_NON_DIR", `Cannot overwrite non-directory with directory: cp returned EISDIR (cannot overwrite non-directory ${b} with directory ${a}) ${b}`);
            } else if (dn?.kind === "dir") throw cpError("ERR_FS_CP_NON_DIR_TO_DIR", `Cannot overwrite directory with non-directory: cp returned EISDIR (cannot overwrite directory ${b} with non-directory ${a}) ${b}`);
            const made = new Set<string>();
            /** One file: kept when it exists and `force` is off (or refused with `errorOnExist`). */
            const file = async (txn: number, from: string, to: string, exists: boolean) => {
                if (exists && !force) {
                    if (o.errorOnExist) throw cpError("ERR_FS_CP_EEXIST", `Target already exists: cp returned EEXIST (${shown(to)} already exists) ${shown(to)}`);
                    return;
                }
                await copyOne(txn, from, to, "w", "cp", a);
            };
            /** A folder: its own folder at `to`, then each entry, folders first or not as the listing gives them. */
            const tree = async (txn: number, from: string, to: string) => {
                await mkdirs(txn, to, "cp", b, made);
                for (const e of await listAll(from, a)) {
                    const f = `${from}/${e.name}`, t = `${to}/${e.name}`;
                    const here = made.has(t) ? null : await nodeAt(t, "stat", b);
                    if (e.kind === "dir") {
                        if (here && here.kind !== "dir") throw cpError("ERR_FS_CP_DIR_TO_NON_DIR", `Cannot overwrite non-directory with directory: cp returned EISDIR (cannot overwrite non-directory ${shown(t)} with directory ${shown(f)}) ${shown(t)}`);
                        await tree(txn, f, t);
                    } else {
                        if (here?.kind === "dir") throw cpError("ERR_FS_CP_NON_DIR_TO_DIR", `Cannot overwrite directory with non-directory: cp returned EISDIR (cannot overwrite directory ${shown(t)} with non-directory ${shown(f)}) ${shown(t)}`);
                        await file(txn, f, t, !!here);
                    }
                }
            };
            await inTxn("cp", a, async (txn) => {
                const parent = rb.slice(0, Math.max(0, rb.lastIndexOf("/")));
                if (parent) await mkdirs(txn, parent, "cp", b, made);
                if (sn.kind === "dir") await tree(txn, ra, rb);
                else await file(txn, ra, rb, !!dn);
            });
        },
        /** A new folder named `prefix` and six characters, made over `mkdir`; resolves to its path. */
        async mkdtemp(prefix: unknown) {
            const given = pathArg(prefix);
            for (let i = 0; i < TEMP_TRIES; i++) {
                const r = crypto.getRandomValues(new Uint8Array(6));
                const path = given + [...r].map((v) => TEMP_CHARS[v % TEMP_CHARS.length]).join("");
                const rel = relOf(path, "mkdtemp", "EEXIST");
                try { await inTxn("mkdtemp", path, (txn) => ask("mkdir", [rel, txn], "mkdtemp", path)); } catch (e) {
                    if ((e as NodeError)?.code === "EEXIST") continue;
                    throw e;
                }
                return path;
            }
            throw nodeError("EEXIST", "mkdtemp", `${given}XXXXXX`);
        },
    };
    return members;
}
