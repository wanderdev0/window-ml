// files-thumb-serve.ts — the offscreen document's side of the `files.thumbnail` command: one image file of a session's `/files/` read through the one ranged reader, checked on its stat and header, and handed to the image worker to draw (FILE_THUMBNAILS.md, "Where the drawing happens, and its bounds").

// The worker names the session from its own record (session-commands.ts checks the command's sender and session first);
// this side opens a channel, sets that session, reads one file and disposes of the channel, so nothing is held between
// requests. Every refusal is one of the fixed sentences below: a reader's own message carries the path, so none is passed
// on. The bounds live here, the one place a changed figure moves its boundary tests with it.

import { FILES_CHUNK, type FilesChannel, type FileStat } from "../python/files-reader";
import type { FileThumbnail } from "./session-host";
import { imageHeader, type ImageHeader } from "./image-header";
import { b64ToBytes } from "../contract/bytes-b64";
import { imageMime } from "../sw/body-read";
import { isFilePath } from "./mount-path";

/** The most bytes of FILE a thumbnail is read from: the runtime's own file cap for a PDF and the hub's file chunks. */
export const THUMB_SOURCE_MAX = 20 * 1024 * 1024;
/** The most pixels a header may claim: the decoder materialises the full image (about 1.07x its RGBA, measured), so
 *  40 MP is a budget of about 170 MB in the offscreen document. */
export const THUMB_PIXELS_MAX = 40_000_000;
/** The longest side of a drawn thumbnail, in px: the grid tile's 88 px minimum width at about 2x. */
export const THUMB_SIDE = 160;
/** The most bytes of image one answer carries (64 KiB as base64: one sixteenth of a hub message). */
export const THUMB_MAX_BYTES = 48 * 1024;
/** The wall-clock cap on one decode and encode; past it the worker is terminated. */
export const THUMB_TIMEOUT_MS = 5_000;
/** The wall-clock cap on reading one file (its stat, open and reads, together); past it the request is answered
 *  unavailable, its admission freed and its channel disposed, so a read that never settles cannot hold a slot. */
export const THUMB_READ_TIMEOUT_MS = 10_000;
/** The most draws waiting behind the one in flight; past it a request is answered busy. */
export const THUMB_QUEUE_MAX = 16;
/** The longest side of the picture `files.image` answers, in px: one fixed size, for the file viewer (REPLY_IMAGES.md). */
export const IMAGE_SIDE = 2048;
/** The most bytes of image one `files.image` answer carries. */
export const IMAGE_MAX_BYTES = 1024 * 1024;
/** How much of a file is read to name its format and size: a JPEG's frame header can sit behind large EXIF blocks. */
export const THUMB_HEAD_BYTES = 256 * 1024;
/** The WebP qualities tried in turn while an encode is over `THUMB_MAX_BYTES`. */
export const THUMB_QUALITIES = [0.8, 0.6, 0.4] as const;

/** The fixed sentences of every refusal (FILE_THUMBNAILS.md, "Failures, and their text"). None names a path, a stored
 *  name or a setting; the two figures in `tooLargeBytes` and `tooLargePixels` are about the file itself. */
export const THUMB_SENTENCE = {
    noRuntime: "this runtime draws no thumbnails",
    mount: "the only mount with thumbnails is files",
    path: "path is a file under /files/, written without a leading slash",
    notAFile: "not a file",
    shared: "this file cannot be read: its name is shared by two entries",
    hidden: "this file is hidden",
    noSuchFile: "no such file",
    noRaster: "no thumbnail for this kind of file",
    noSize: "the image's size could not be read",
    notDrawn: "the image could not be drawn",
    /** `files.image` only: the image was drawn and its file is fine, but no quality fits the answer's bytes. */
    overCap: "the picture is too large to show at this size",
    tooLong: "the preview took too long",
    busy: "busy drawing previews, try again",
    unavailable: "the session's files could not be read",
} as const;

/** A figure in a sentence: one decimal, a whole number without it. */
const figure = (n: number): string => { const s = n.toFixed(1); return s.endsWith(".0") ? s.slice(0, -2) : s; };
/** "too large to preview: 31.2 MB; previews are read up to 20 MB" (MB here is 2^20 bytes, as the panel shows sizes). */
export const tooLargeBytes = (bytes: number): string => `too large to preview: ${(bytes / 2 ** 20).toFixed(1)} MB; previews are read up to ${figure(THUMB_SOURCE_MAX / 2 ** 20)} MB`;
/** "too large to preview: 96 megapixels; previews are drawn up to 40" */
export const tooLargePixels = (pixels: number): string => `too large to preview: ${figure(pixels / 1e6)} megapixels; previews are drawn up to ${figure(THUMB_PIXELS_MAX / 1e6)}`;

/** A failure kind the command answers with. */
export type ThumbFail = "invalid" | "not-found" | "forbidden" | "unsupported" | "failed" | "unavailable";
/** An answer: the picture, or the command's own failure kind with its fixed sentence. */
export type FilesThumbAnswer = { ok: FileThumbnail } | { fail: ThumbFail; message: string };

/** Which sentences each failure kind may carry: anything else is replaced by the kind's first, so no text a server or
 *  a reader made up reaches a client (red-team property 7). */
const ALLOWED: Record<ThumbFail, readonly (string | RegExp)[]> = {
    invalid: [THUMB_SENTENCE.path, THUMB_SENTENCE.notAFile, THUMB_SENTENCE.shared, THUMB_SENTENCE.noSize,
        /^too large to preview: \d+\.\d MB; previews are read up to \d+(\.\d)? MB$/, /^too large to preview: \d+(\.\d)? megapixels; previews are drawn up to \d+(\.\d)?$/],
    "not-found": [THUMB_SENTENCE.noSuchFile],
    forbidden: [THUMB_SENTENCE.hidden],
    unsupported: [THUMB_SENTENCE.noRaster, THUMB_SENTENCE.noRuntime, THUMB_SENTENCE.mount],
    failed: [THUMB_SENTENCE.notDrawn, THUMB_SENTENCE.tooLong, THUMB_SENTENCE.overCap],
    unavailable: [THUMB_SENTENCE.unavailable, THUMB_SENTENCE.busy],
};

/**
 * A refusal as a client may read it: the kind, and the sentence when it is one this kind may carry, else the kind's
 * default. A kind that is not one of the command's is `unavailable`.
 * @param fail the kind a server answered
 * @param message the sentence it gave
 */
export function thumbRefusal(fail: unknown, message: unknown): { fail: ThumbFail; message: string } {
    const kind: ThumbFail = typeof fail === "string" && Object.hasOwn(ALLOWED, fail) ? fail as ThumbFail : "unavailable";
    const ok = typeof message === "string" && ALLOWED[kind].some((a) => (typeof a === "string" ? a === message : a.test(message)));
    return { fail: kind, message: ok ? message as string : ALLOWED[kind][0] as string };
}

/** The two pictures a runtime draws of a file: the grid's tile (`files.thumbnail`) and the viewer's (`files.image`). */
export type PictureKind = "tile" | "image";
/** What one kind of picture is held to: its longest side in px, and its most bytes of image. */
export interface PictureBounds { side: number; maxBytes: number }
/** The bounds of each kind, the one place they are read from: a message names a kind, never a figure, so no caller can
 *  ask for a size of its own. */
export const PICTURE_BOUNDS: Readonly<Record<PictureKind, PictureBounds>> = {
    tile: { side: THUMB_SIDE, maxBytes: THUMB_MAX_BYTES },
    image: { side: IMAGE_SIDE, maxBytes: IMAGE_MAX_BYTES },
};

/** The size a picture of `w` x `h` is drawn at: its longest side at most the kind's, never enlarged, never zero. */
export function pictureFit(w: number, h: number, kind: PictureKind): { width: number; height: number } {
    const { side } = PICTURE_BOUNDS[kind], scale = Math.min(1, side / Math.max(w, h));
    return { width: Math.max(1, Math.min(side, Math.round(w * scale))), height: Math.max(1, Math.min(side, Math.round(h * scale))) };
}
/** {@link pictureFit} for a tile. */
export const thumbFit = (w: number, h: number): { width: number; height: number } => pictureFit(w, h, "tile");

/** Is `n` a side a picture of `kind` may have: a whole number from 1 to the kind's longest. */
export const isPictureSide = (n: unknown, kind: PictureKind): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= PICTURE_BOUNDS[kind].side;

/** What every drawn picture's data URL starts with. */
const WEBP_PREFIX = "data:image/webp;base64,";
/** A WebP data URL with clean base64 and its decoded size: the one shape a drawn picture may take. */
const WEBP_URL = /^data:image\/webp;base64,([A-Za-z0-9+/]*={0,2})$/;

/** How many bytes a clean WebP data URL holds, or null when `image` is not one. */
function webpBytes(image: string): number | null {
    const b64 = WEBP_URL.exec(image)?.[1];
    if (!b64 || b64.length % 4 !== 0) return null;
    return (b64.length * 3) / 4 - (b64.endsWith("==") ? 2 : b64.endsWith("=") ? 1 : 0);
}

/**
 * Is `image` a picture of `kind` that a command may answer: a WebP data URL with clean base64, within the kind's bytes.
 * The viewer's picture must also name, in its own header, a size within the side; a tile's header is checked by the page.
 * @param image what the drawing answered
 * @param kind which picture was asked for
 */
export function isPictureImage(image: unknown, kind: PictureKind): image is string {
    const { maxBytes } = PICTURE_BOUNDS[kind];
    if (typeof image !== "string" || image.length > Math.ceil(maxBytes / 3) * 4 + 64) return false;
    const bytes = webpBytes(image);
    if (!bytes || bytes > maxBytes) return false;
    if (kind === "tile") return true;
    const head = b64ToBytes(image.slice(WEBP_PREFIX.length, WEBP_PREFIX.length + 64)), h = head && imageHeader(head);
    return h?.format === "webp" && isPictureSide(h.width, kind) && isPictureSide(h.height, kind);
}

/** The sentence for a drawing that was not accepted: over the bytes has its own for the viewer's picture, whose file is fine. */
export const undrawnSentence = (drawn: { image?: unknown } | { refused: "timeout" | "error" | "over-cap" }, kind: PictureKind): string => {
    if ("refused" in drawn && drawn.refused === "timeout") return THUMB_SENTENCE.tooLong;
    const over = "refused" in drawn ? drawn.refused === "over-cap" : typeof drawn.image === "string" && (webpBytes(drawn.image) ?? 0) > PICTURE_BOUNDS[kind].maxBytes;
    return over && kind === "image" ? THUMB_SENTENCE.overCap : THUMB_SENTENCE.notDrawn;
};
/** The formats a source may be named as: the five rasters the runtime draws. */
const FORMATS = new Set<unknown>(["png", "jpeg", "gif", "webp", "bmp"]);
const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Is `v` a whole answer of `kind`: every field of its type, the picture and its sides within the kind's bounds. */
export function isPictureAnswer(v: unknown, kind: PictureKind): v is FileThumbnail {
    const t = v as FileThumbnail | null;
    return !!t && typeof t === "object" && isPictureImage(t.image, kind) && isPictureSide(t.width, kind) && isPictureSide(t.height, kind)
        && !!t.source && whole(t.source.width) && whole(t.source.height) && FORMATS.has(t.source.format)
        && whole(t.size) && whole(t.mtimeMs);
}
/** {@link isPictureImage} for a tile. */
export const isThumbImage = (image: unknown): image is string => isPictureImage(image, "tile");

/** What the drawing is asked: the file's bytes (transferred), the size to draw them at, and which picture it is (a tile
 *  when absent), which names the bounds and the queue. */
export interface ThumbDrawRequest { bytes: ArrayBuffer; width: number; height: number; kind?: PictureKind }
/** What the drawing answers: the picture, or why there is none. */
export type ThumbDrawn = { image: string; width: number; height: number } | { refused: "busy" | "timeout" | "error" | "over-cap" };

/** What the server needs: a fresh channel on the `files` volume, and the image worker's host. */
export interface FilesThumbDeps {
    open: () => FilesChannel;
    draw: (req: ThumbDrawRequest) => Promise<ThumbDrawn>;
    /** The read cap, in ms; `THUMB_READ_TIMEOUT_MS` when absent (a test shortens it). */
    readTimeoutMs?: number;
}

/** Thrown by a channel wait that ran past the read cap. */
class ReadTimeout extends Error {}

/** The reader's refusal of a stat or an open as the command's: never its message, which carries the path. */
function readerRefusal(code: unknown, at: "stat" | "open"): FilesThumbAnswer {
    switch (code) {
        case "ENOENT": case "ENOTDIR": return { fail: "not-found", message: THUMB_SENTENCE.noSuchFile };
        case "EISDIR": return { fail: "invalid", message: THUMB_SENTENCE.notAFile };
        // At stat, EACCES is only a shown name two stored entries share (a hidden entry is stat'ed and marked); at open,
        // after a stat that found one entry, it is the hidden rule.
        case "EACCES": return at === "stat" ? { fail: "invalid", message: THUMB_SENTENCE.shared } : { fail: "forbidden", message: THUMB_SENTENCE.hidden };
        default: return { fail: "unavailable", message: THUMB_SENTENCE.unavailable };
    }
}

/** Read `length` bytes from `position` into `dest` in `FILES_CHUNK` pieces; the count read (short at the end of file). */
async function readInto(ch: FilesChannel, fd: number, dest: Uint8Array, position: number, length: number, within: <T>(p: Promise<T>) => Promise<T>): Promise<number> {
    let got = 0;
    while (got < length) {
        const want = Math.min(FILES_CHUNK, length - got);
        const n = await within(ch.read(fd, position + got, want, dest.subarray(got, got + want)));
        if (n <= 0) break;
        got += n;
    }
    return got;
}

/**
 * The server for `files.thumbnail`.
 * @param deps the channel opener and the drawing
 * @returns `thumbnail`, which answers one request
 */
export function filesThumbServer(deps: FilesThumbDeps) {
    return { thumbnail: filesPictureServer(deps, "tile").picture };
}

/**
 * The server for one kind of picture of a file, over the one ranged reader.
 * @param deps the channel opener and the drawing
 * @param kind which picture this server answers; its bounds are the kind's, never a request's
 * @returns `picture`, which answers one request
 */
export function filesPictureServer(deps: FilesThumbDeps, kind: PictureKind) {
    // Requests past the drawing's queue plus the one in flight are refused before a channel opens, so at most that many
    // file buffers (each up to THUMB_SOURCE_MAX) are held at once, however many tiles a grid asks for.
    let admitted = 0;   // state: plumbing, requests between admission and answer
    return {
        /**
         * A picture of one file.
         * @param session the session's hash, as the worker resolved it
         * @param path the file, session-relative (`agent/plot.png`, `attached/<handle>/photo.jpg`)
         */
        async picture(session: unknown, path: unknown): Promise<FilesThumbAnswer> {
            if (typeof session !== "string" || !session) return { fail: "unavailable", message: THUMB_SENTENCE.unavailable };
            if (!isFilePath(path)) return { fail: "invalid", message: THUMB_SENTENCE.path };
            if (admitted > THUMB_QUEUE_MAX) return { fail: "unavailable", message: THUMB_SENTENCE.busy };
            admitted++;
            try { return await one(session, path); } finally { admitted--; }
        },
    };

    /** One admitted request: stat, header, body, drawing, with the channel closed on every path. */
    async function one(session: string, path: string): Promise<FilesThumbAnswer> {
        const ch = deps.open();
        let fd: number | null = null;
        // One deadline for every channel wait (stat, open, reads, close); the drawing has its own cap in thumb-host.
        const deadline = Date.now() + (deps.readTimeoutMs ?? THUMB_READ_TIMEOUT_MS);
        let timedOut = false;
        const within = <T>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
            const t = setTimeout(() => { timedOut = true; reject(new ReadTimeout()); }, Math.max(0, deadline - Date.now()));
            p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
        });
        try {
            ch.setSession(session);
            // The stat decides before a byte is read: a directory, a hidden entry, a file past the byte bound.
            let st: FileStat;
            try { st = await within(ch.stat(path)); } catch (e) { if (e instanceof ReadTimeout) throw e; return readerRefusal((e as { code?: unknown })?.code, "stat"); }
            if (st.kind !== "file") return { fail: "invalid", message: THUMB_SENTENCE.notAFile };
            if (st.hidden) return { fail: "forbidden", message: THUMB_SENTENCE.hidden };
            if (st.size > THUMB_SOURCE_MAX) return { fail: "invalid", message: tooLargeBytes(st.size) };
            let size: number;
            try { ({ fd, size } = await within(ch.open(path))); } catch (e) { if (e instanceof ReadTimeout) throw e; return readerRefusal((e as { code?: unknown })?.code, "open"); }
            if (size > THUMB_SOURCE_MAX) return { fail: "invalid", message: tooLargeBytes(size) };
            // The header: the format by magic bytes and the size it claims, holding at most THUMB_HEAD_BYTES.
            const headLen = Math.min(size, THUMB_HEAD_BYTES);
            const head = new Uint8Array(headLen);
            const gotHead = await readInto(ch, fd, head, 0, headLen, within);
            const first = head.subarray(0, gotHead);
            const header: ImageHeader | null = imageHeader(first);
            if (!header) {
                const named = imageMime(first);
                // One of the five formats whose header names no size is refused as such; anything else is not a raster here.
                return named && /^image\/(png|jpeg|gif|webp|bmp)$/.test(named) ? { fail: "invalid", message: THUMB_SENTENCE.noSize } : { fail: "unsupported", message: THUMB_SENTENCE.noRaster };
            }
            if (header.width * header.height > THUMB_PIXELS_MAX) return { fail: "invalid", message: tooLargePixels(header.width * header.height) };
            // The rest, into one buffer that is transferred to the worker.
            const all = new Uint8Array(size);
            all.set(first);
            const rest = gotHead < size ? await readInto(ch, fd, all.subarray(gotHead), gotHead, size - gotHead, within) : 0;
            // Transferred whole when the read filled it; a file that shrank under the read is cut to what was read.
            const bytes = gotHead + rest === size ? all.buffer : all.buffer.slice(0, gotHead + rest);
            // A JPEG whose EXIF turns it a quarter turn is decoded upright, so the box is fitted to the turned size.
            const turned = header.orientation !== undefined && header.orientation >= 5;
            const shown = turned ? { width: header.height, height: header.width } : { width: header.width, height: header.height };
            const fit = pictureFit(shown.width, shown.height, kind);
            let drawn: ThumbDrawn;
            try { drawn = await deps.draw({ bytes, ...fit, ...(kind === "tile" ? {} : { kind }) }); } catch { return { fail: "failed", message: THUMB_SENTENCE.notDrawn }; }
            if ("refused" in drawn) {
                if (drawn.refused === "busy") return { fail: "unavailable", message: THUMB_SENTENCE.busy };
                return { fail: "failed", message: undrawnSentence({ refused: drawn.refused }, kind) };
            }
            // Checked again here, whatever the drawing said: the side, and the image's shape and bytes.
            if (!isPictureImage(drawn.image, kind) || !isPictureSide(drawn.width, kind) || !isPictureSide(drawn.height, kind)) {
                return { fail: "failed", message: undrawnSentence(drawn, kind) };
            }
            return { ok: {
                image: drawn.image, width: drawn.width, height: drawn.height,
                source: { width: shown.width, height: shown.height, format: header.format },
                size, mtimeMs: st.mtimeMs,
            } };
        } catch {
            return { fail: "unavailable", message: THUMB_SENTENCE.unavailable };
        } finally {
            // After a timeout the channel is not waited on again: disposing of it is the only clean-up.
            if (fd !== null && !timedOut) { try { await within(ch.close(fd)); } catch { /* the channel is going anyway */ } }
            ch.dispose();
        }
    }
}
