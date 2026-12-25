// files-read-serve.ts — the offscreen document's side of `files.read`: one range of one file of a session's `/files/`, for the person's Download (docs/spec/FILE_MANAGE.md).

// Read through the model's own ranged reader, so a hidden file is refused and a masked one gives its fakes, whatever the
// range's edges cut through. A fresh channel each time; nothing is kept between ranges. Every refusal is one of
// READ_SENTENCE's: a reader's own message carries the path, so none is passed on.

import type { FilesChannel, FsError } from "../python/files-reader";
import { bytesToB64 } from "../contract/bytes-b64";
import { READ_SENTENCE, isReadRange, tellsMasked, type FileReadAnswer, type ReadFail } from "./files-read";
import { isFilePath } from "./mount-path";

/** The wall-clock cap on one range's channel waits; past it the request is answered unavailable and its channel disposed. */
export const READ_TIMEOUT_MS = 10_000;

/** What the server needs: a fresh channel on the `files` volume, which calls `onMasked` when the mask changed a range it read. */
export interface FilesReadDeps {
    open: (onMasked: () => void) => FilesChannel;
    /** the cap, in ms; {@link READ_TIMEOUT_MS} when absent (a test shortens it) */
    timeoutMs?: number;
}

/**
 * A file's version as an answer carries it: a digest keyed with this server's own random salt. The stored one never
 * leaves, since an attached file's is the hash of its real bytes, by which a guess at a value the mask hides could be
 * checked. The session and the path are in it, so a version is good for its own file only and two files never compare.
 * @param salt the server's, never sent
 * @param parts the session, the path and the stored version
 */
async function opaqueVersion(salt: string, ...parts: string[]): Promise<string> {
    const d = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify([salt, ...parts]))));
    return [...d.subarray(0, 16)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const refuse = (fail: ReadFail, message: string): FileReadAnswer => ({ fail, message });

/**
 * The reader's refusal as the command's, by its code and never by its text.
 * @param e what the channel rejected with
 * @param at the call it came from: at a stat, EACCES is only a shown name two entries share
 */
function refusal(e: unknown, at: "stat" | "read"): FileReadAnswer {
    switch ((e as Partial<FsError> | null)?.code) {
        case "ENOENT": case "ENOTDIR": return refuse("not-found", READ_SENTENCE.missing);
        case "EISDIR": return refuse("invalid", READ_SENTENCE.notAFile);
        case "EACCES": return at === "stat" ? refuse("invalid", READ_SENTENCE.shared) : refuse("forbidden", READ_SENTENCE.hidden);
        default: return refuse("unavailable", READ_SENTENCE.unavailable);
    }
}

/**
 * The server for `files.read`.
 * @param deps the channel opener
 */
export function filesReadServer(deps: FilesReadDeps) {
    const salt = [...crypto.getRandomValues(new Uint8Array(32))].join();
    /** Stat, open, and read one range on a channel; the caller disposes of it. */
    async function range(ch: FilesChannel, masked: () => boolean, session: string, path: string, offset: number, length: number, version?: string): Promise<FileReadAnswer> {
        let at: "stat" | "read" = "stat";
        try {
            await ch.stat(path);   // tells a shared name from a hidden file, both EACCES; the open refuses a folder and a hidden file
            at = "read";
            const f = await ch.open(path);
            const now = await opaqueVersion(salt, session, path, f.version);
            if (version !== undefined && version !== now) return refuse("conflict", READ_SENTENCE.changed);
            const buf = new Uint8Array(Math.max(0, Math.min(length, f.size - offset)));
            const n = buf.length ? await ch.read(f.fd, offset, buf.length, buf) : 0;
            if (n !== buf.length) return refuse("unavailable", READ_SENTENCE.unavailable);
            return { ok: { size: f.size, version: now, base64: bytesToB64(buf), ...(masked() && tellsMasked(offset, length) ? { masked: true } : {}) } };
        } catch (e) { return refusal(e, at); }
    }
    return {
        /**
         * One range of one file, masked as the model reads it; empty past the end.
         * @param session the session's hash, as the worker resolved it
         * @param path a shown path under `/files/`
         * @param offset the first byte
         * @param length the most bytes, 1 to `FILE_READ_MAX`
         * @param version the version an earlier range answered; another one there now is a conflict
         */
        async read(session: unknown, path: unknown, offset: unknown, length: unknown, version?: unknown): Promise<FileReadAnswer> {
            if (!isFilePath(path)) return refuse("invalid", READ_SENTENCE.path);
            if (!isReadRange(offset, length, version)) return refuse("invalid", READ_SENTENCE.range);
            if (typeof session !== "string" || !session) return refuse("unavailable", READ_SENTENCE.unavailable);
            let masked = false;
            const ch = deps.open(() => { masked = true; });
            let timer: ReturnType<typeof setTimeout> | undefined;
            const late = new Promise<FileReadAnswer>((resolve) => { timer = setTimeout(() => resolve(refuse("unavailable", READ_SENTENCE.unavailable)), deps.timeoutMs ?? READ_TIMEOUT_MS); });
            try {
                ch.setSession(session);
                return await Promise.race([range(ch, () => masked, session, path, offset as number, length as number, version as string | undefined), late]);
            } catch { return refuse("unavailable", READ_SENTENCE.unavailable); } finally { clearTimeout(timer); ch.dispose(); }
        },
    };
}
