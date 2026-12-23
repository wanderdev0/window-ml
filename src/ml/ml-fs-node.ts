// ml-fs-node.ts — what `ml.fs` shares between its binding and its file handle: Node's error shapes, the encodings a read decodes to, and the size bounds of one read.

import { quotedPath } from "../python/files-reader";
import { holdsRefusedChar, NEW_NAME_SENTENCE } from "../session/new-name";

/** The most bytes `readFile` returns whole: past it, read by range (`open` and `handle.read`). */
export const ML_FS_READFILE_MAX = 8 * 1024 * 1024;

/** The most bytes one `handle.read` moves: the reader's chunk (files-reader.ts `FILES_CHUNK`). */
export const ML_FS_READ_MAX = 512 * 1024;

/** The text of each error code, as Node words it. */
export const DESC: Record<string, string> = {
    ENOENT: "no such file or directory", ENOTDIR: "not a directory", EISDIR: "illegal operation on a directory",
    EBADF: "bad file descriptor", EACCES: "permission denied", EROFS: "read-only file system", EEXIST: "file already exists",
    ENOSPC: "no space left on device", ENOTEMPTY: "directory not empty", EINVAL: "invalid argument", EIO: "i/o error", EAGAIN: "resource temporarily unavailable", ENOSYS: "function not implemented",
};

/** The encodings a read decodes to; anything else is refused by name. */
const ENCODINGS = ["utf8", "utf-8", "latin1", "base64", "hex"] as const;

/** One encoding a read decodes to. */
export type Encoding = typeof ENCODINGS[number];

/** An `Error` shaped as Node's: `code`, `syscall` and, when the call named them, `path` and `dest`. */
export type NodeError = Error & { code: string; syscall?: string; path?: string; dest?: string };

/**
 * A Node-shaped error. The message is Node's form, built here from the code: never a text the channel sent. An EINVAL
 * on a path (the destination, of two) holding a character no new name may says that rule instead, with no path;
 * `readlink`'s EINVAL is about links and sets no name.
 * @param code the error code
 * @param syscall the call, as Node names it
 * @param path the path as the caller wrote it, if any
 * @param dest a two-path call's second path (`link`, `symlink`), as Node's `dest`
 */
export function nodeError(code: string, syscall: string, path?: string, dest?: string): NodeError {
    const refusedName = code === "EINVAL" && syscall !== "readlink" && holdsRefusedChar(dest ?? path ?? "");
    const e = new Error(refusedName ? `EINVAL: ${NEW_NAME_SENTENCE}, ${syscall}` : `${code}: ${DESC[code] ?? DESC.EIO}, ${syscall}${path === undefined ? "" : ` ${quotedPath(path)}`}${dest === undefined ? "" : ` -> ${quotedPath(dest)}`}`) as NodeError;
    e.code = code;
    e.syscall = syscall;
    if (path !== undefined) e.path = path;
    if (dest !== undefined) e.dest = dest;
    return e;
}

/** An error with a code of its own (ERR_*), as Node's argument checks throw. */
export function codeError(code: string, message: string, Kind: ErrorConstructor = Error): NodeError {
    const e = new Kind(message) as NodeError;
    e.code = code;
    return e;
}

/** The refusal of a member or form `ml.fs` does not have. */
export const unsupported = (what: string, instead: string) => codeError("ERR_ML_FS_UNSUPPORTED", `ml.fs: ${what} is not supported: ${instead}.`);

/**
 * A channel failure as the caller's error: a reader code becomes Node's error for this call; anything without one (the
 * worker's own sentence: a budget, a malformed request) is passed on as it is.
 */
export function asNodeError(e: unknown, syscall: string, path?: string): Error {
    const code = (e as { code?: unknown })?.code;
    if (typeof code === "string" && code in DESC) return nodeError(code, syscall, path);
    return e instanceof Error ? e : new Error(String(e));
}

/** The encoding an options argument names, or null for bytes; refuses one this API does not decode. */
export function encodingOf(options: unknown): Encoding | null {
    const enc = typeof options === "string" ? options : options && typeof options === "object" ? (options as { encoding?: unknown }).encoding : undefined;
    if (enc === undefined || enc === null || enc === "buffer") return null;
    const e = String(enc).toLowerCase();
    if ((ENCODINGS as readonly string[]).includes(e)) return e as Encoding;
    throw unsupported(`the encoding ${JSON.stringify(enc)}`, `supported: ${ENCODINGS.join(", ")}, or none for bytes`);
}

/** Bytes decoded as Node's `Buffer.toString` does: invalid UTF-8 becomes U+FFFD, and a BOM is kept. */
export function decode(b: Uint8Array, enc: Encoding): string {
    if (enc === "utf8" || enc === "utf-8") return new TextDecoder("utf-8", { ignoreBOM: true }).decode(b);
    let s = "";
    for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000));
    if (enc === "latin1") return s;
    if (enc === "base64") return toB64(b);
    let h = "";
    for (const x of b) h += x.toString(16).padStart(2, "0");
    return h;
}

/** The base64 alphabet. Coded here rather than with `atob`/`btoa`: the world's globals are not this module's to rely on. */
export const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as base64, as Node's `Buffer.toString("base64")` writes them. */
export function toB64(b: Uint8Array): string {
    let s = "";
    for (let i = 0; i < b.length; i += 3) {
        const x = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
        s += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (i + 1 < b.length ? B64[(x >> 6) & 63] : "=") + (i + 2 < b.length ? B64[x & 63] : "=");
    }
    return s;
}

/** A member's last argument is a callback: the callback form, refused at the call. */
export function noCallback(name: string, args: unknown[]): void {
    if (typeof args[args.length - 1] === "function") throw unsupported(`the callback form of ${name}`, "use the promise form, await ml.fs." + name + "(…)");
}

/** An abort as Node's: `AbortError`, `ABORT_ERR`. */
export const abortError = () => Object.assign(new Error("The operation was aborted"), { name: "AbortError", code: "ABORT_ERR" });
