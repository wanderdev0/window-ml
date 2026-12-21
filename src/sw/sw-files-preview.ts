// sw-files-preview.ts — the worker's side of the shelf's `files.preview` command: the start of one file of a session's `/files/`, read by the offscreen document (files-preview-serve.ts) under the session the command handler resolved.

// The session is the handler's, checked against this runtime's index (session-commands.ts), never a field a client or
// the offscreen answer chose. The answer is rebuilt field by field; a refusal keeps only a sentence the command may
// carry (`previewRefusal`), so nothing else the offscreen document could say reaches a client.

import { ensureOffscreen } from "./sw-offscreen";
import type { FilePreview } from "../session/session-host";
import { PREVIEW_SENTENCE } from "../session/files-preview";
import { previewRefusal, type FilesPreviewAnswer } from "../session/files-preview-serve";

/** How the worker reaches the offscreen document; replaced in tests. */
export interface PreviewRelayDeps { send: (msg: unknown) => Promise<unknown> }

const defaultDeps: PreviewRelayDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

const count = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n) && n >= 0;

/** Is `v` an answer of the server's shape: every field of its type, `text` a string or absent. */
function isPreview(v: unknown): v is FilePreview {
    const p = v as FilePreview;
    return !!p && typeof p === "object" && count(p.size) && count(p.read) && typeof p.stopped === "boolean"
        && (p.text === undefined || typeof p.text === "string");
}

/**
 * The start of one file of a session.
 * @param hash the session, as the command handler resolved it
 * @param path the file, session-relative, its shape checked by the handler
 * @param max the most bytes to read, already clamped by the handler
 * @param deps how to reach the offscreen document
 * @returns the preview or the command's refusal; a throw when the offscreen document gave no usable answer
 */
export async function previewSessionFile(hash: string, path: string, max: number, deps: PreviewRelayDeps = defaultDeps): Promise<FilesPreviewAnswer> {
    const r = await deps.send({ type: "FILES_PREVIEW", session: hash, path, max }) as { ok?: unknown; fail?: unknown; message?: unknown } | null | undefined;
    if (r && typeof r === "object" && isPreview(r.ok)) {
        const { size, text, read, stopped } = r.ok;
        return { ok: text === undefined ? { size, read, stopped } : { size, text, read, stopped } };
    }
    if (r && typeof r === "object" && "ok" in r) return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
    if (r && typeof r === "object" && typeof r.fail === "string") return previewRefusal(r.fail, r.message);
    throw new Error("the offscreen document gave no preview");
}
