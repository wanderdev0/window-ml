// files-image-serve.ts — the offscreen document's side of the `files.image` command: one image file of a session's `/files/` drawn at the file viewer's size, through the thumbnail's own server (REPLY_IMAGES.md, "What is drawn").

// It is `files.thumbnail` with other bounds: the same reader, header check, source bounds, worker, refusals and checks on
// the answer (files-thumb-serve.ts). The size is fixed here and no request carries one, so the command cannot be stepped
// up into a full read. The file's own bytes never leave the runtime.

import { filesPictureServer, isPictureAnswer, type FilesThumbAnswer, type FilesThumbDeps } from "./files-thumb-serve";
import type { FileThumbnail } from "./session-host";

export { IMAGE_MAX_BYTES, IMAGE_SIDE } from "./files-thumb-serve";

/** An answer to `files.image`: the picture, or the thumbnail's failure kinds with their fixed sentences. */
export type FilesImageAnswer = FilesThumbAnswer;

/**
 * The server for `files.image`.
 * @param deps the channel opener and the drawing, as the thumbnail's
 * @returns `image`, which answers one request
 */
export function filesImageServer(deps: FilesThumbDeps) {
    return { image: filesPictureServer(deps, "image").picture };
}

/** Is `v` an answer `files.image` may give: its picture a clean WebP data URL within `IMAGE_MAX_BYTES` and `IMAGE_SIDE`. */
export const isFileImage = (v: unknown): v is FileThumbnail => isPictureAnswer(v, "image");
