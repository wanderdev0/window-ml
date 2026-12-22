// sw-files-thumb.ts — the worker's side of the `files.thumbnail` command: one image file of a session's `/files/`, drawn by the offscreen document (files-thumb-serve.ts) under the session the command handler resolved.

// The session is the handler's, checked against this runtime's index (session-commands.ts), never a field a client or
// the offscreen answer chose. The answer is rebuilt field by field and its picture checked again; a refusal keeps only
// a sentence the command may carry (`thumbRefusal`), so nothing else the offscreen document could say reaches a client.

import { ensureOffscreen } from "./sw-offscreen";
import type { FileThumbnail } from "../session/session-host";
import { isThumbImage, thumbRefusal, THUMB_SIDE, type FilesThumbAnswer } from "../session/files-thumb-serve";

/** How the worker reaches the offscreen document; replaced in tests. */
export interface ThumbRelayDeps { send: (msg: unknown) => Promise<unknown> }

const defaultDeps: ThumbRelayDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

const FORMATS = new Set(["png", "jpeg", "gif", "webp", "bmp"]);
const side = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= THUMB_SIDE;
const whole = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n >= 0;

/** Is `v` an answer of the server's shape, every field of its type and the picture within its bounds. */
function isThumbnail(v: unknown): v is FileThumbnail {
    const t = v as FileThumbnail;
    return !!t && typeof t === "object" && isThumbImage(t.image) && side(t.width) && side(t.height)
        && !!t.source && whole(t.source.width) && whole(t.source.height) && FORMATS.has(t.source.format)
        && whole(t.size) && whole(t.mtimeMs);
}

/**
 * A picture of one file of a session.
 * @param hash the session, as the command handler resolved it
 * @param path the file, session-relative, its shape checked by the handler
 * @param deps how to reach the offscreen document
 * @returns the picture or the command's refusal; a throw when the offscreen document gave no usable answer
 */
export async function thumbnailSessionFile(hash: string, path: string, deps: ThumbRelayDeps = defaultDeps): Promise<FilesThumbAnswer> {
    const r = await deps.send({ type: "FILES_THUMB", session: hash, path }) as { ok?: unknown; fail?: unknown; message?: unknown } | undefined;
    if (r && isThumbnail(r.ok)) {
        const { image, width, height, source, size, mtimeMs } = r.ok;
        return { ok: { image, width, height, source: { width: source.width, height: source.height, format: source.format }, size, mtimeMs } };
    }
    if (r && r.ok !== undefined) return { fail: "failed", message: "the image could not be drawn" };
    if (r && typeof r.fail === "string") return thumbRefusal(r.fail, r.message);
    throw new Error("the offscreen document gave no thumbnail");
}
