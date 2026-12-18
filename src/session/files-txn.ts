// files-txn.ts — what a write transaction on the ranged reader holds before it commits: its open writers, a pending
// folder, a file's new bytes composed from Blob ranges, and the error texts of a full quota (split from ranged-reader.ts).

import { quotedPath, type Txn, FILES_CHUNK } from "../python/files-reader";
import type { AgentOp } from "./agent-files";

/** A path as the model writes it, absolute under `/files`: the reader's own (`agent/x`) would read as relative to the
 *  working directory, `/files/agent`, and name `/files/agent/agent/x`. */
export const absolute = (given: string): string => given.startsWith("/") ? given : `/files/${given}`;

/**
 * What ENOSPC says: the file, the quota, where to read what is left, and the two ways out (FILE_ATTACHMENTS.md,
 * "Writes" and "Space and mounts"). The quota is the person's setting, raised only on their word, so the model is told
 * to ask, not to retry.
 */
export const noSpace = (w: { given: string; quota: number }): string =>
    `ENOSPC: ${quotedPath(absolute(w.given))} would take this session's files past their quota of ${Math.round(w.quota / 1048576)} MiB. os.statvfs("/files") in Python or ml.fs.statfs("/files") in exec reads what is left. Remove files under /files/agent/ (os.remove in Python), or ask the person to raise filesQuotaMB (change_setting).`;

/**
 * What ENOSPC says when the browser's own storage ran out before the session's quota (the store's commit threw
 * `QuotaExceededError`): nothing was written, and raising the quota would not help.
 */
export const browserFull = (w: { given: string; quota: number | undefined }): string =>
    `ENOSPC: the browser's own storage is full, so ${quotedPath(absolute(w.given))} was not written; this session's quota of ${w.quota !== undefined && Number.isFinite(w.quota) ? `${Math.round(w.quota / 1048576)} MiB` : "files"} was not reached. Remove files under /files/agent/ (os.remove in Python), or ask the person to free storage in this browser.`;

/** Whether `e` is the browser refusing a write for want of storage (IndexedDB's `QuotaExceededError`). */
export const isBrowserFull = (e: unknown): boolean => (e as { name?: unknown })?.name === "QuotaExceededError";

/** A write descriptor: its pending part, the transaction it lands with, and what its file took before (for the quota). */
export interface Writer {
    session: string;
    txn: Txn;
    /** The stored path (`agent/…`), which the commit writes. */
    path: string;
    /** The path as the caller wrote it, the only one an error or a report names. */
    given: string;
    data: Blob;
    /** The file's stored size when it was opened, which its commit replaces. */
    was: number;
    quota: number;
    sealed: boolean;
    /** A copy's destination (`copyFile`): `data` is the source's stored bytes, written as they are and never spliced,
     *  and the source is asked the hide rule again at the commit. Never given a descriptor, so no code reads it. */
    copyOf?: { path: string; given: string };
}

/** One open transaction: its session and its changes in order, a writer standing for its file's put. */
export interface TxnState { session: string; items: Array<Writer | AgentOp> }

/**
 * Whether a transaction's own queued changes leave `dir` (relative to `agent/`) a folder: true after its mkdir, false
 * after its rmdir or a rename away, the stored path it was renamed from when what is stored there decides, and
 * undefined when the transaction did not touch it and what is stored decides.
 */
export function pendingDir(items: TxnState["items"], dir: string): boolean | string | undefined {
    let made: boolean | string | undefined;
    for (const [k, i] of items.entries()) {
        if ("sealed" in i) continue;
        if (i.op === "mkdir" && i.path === dir) made = true;
        else if (i.op === "rmdir" && i.path === dir) made = false;
        else if (i.op === "rename" && i.from === dir) made = false;
        // A rename onto it: `dir` is now what `from` was at that point of the transaction.
        else if (i.op === "rename" && i.to === dir) made = pendingDir(items.slice(0, k), i.from) ?? i.from;
    }
    return made;
}

/** Zeros, a chunk at a time, for a write past the end or a truncate that grows: a Blob of references, never a whole buffer. */
const ZERO_CHUNK = new Blob([new Uint8Array(FILES_CHUNK)]);

/** `n` zero bytes as a Blob of ZERO_CHUNK references (the comment above says why). */
export function zeros(n: number): Blob {
    const parts: Blob[] = [];
    for (; n > FILES_CHUNK; n -= FILES_CHUNK) parts.push(ZERO_CHUNK);
    if (n > 0) parts.push(ZERO_CHUNK.slice(0, n));
    return new Blob(parts);
}

/** `data` with `bytes` written at `position`: slices of the old Blob around the new bytes, zero-filled past the end. */
export function overwrite(data: Blob, position: number, bytes: Uint8Array): Blob {
    const head = position <= data.size ? data.slice(0, position) : new Blob([data, zeros(position - data.size)]);
    return new Blob([head, bytes as BlobPart, data.slice(position + bytes.length)]);
}
