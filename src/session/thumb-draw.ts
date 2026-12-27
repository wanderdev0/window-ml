// thumb-draw.ts — draws one thumbnail in the image worker: decode at the fitted size, check the bitmap is within the side, encode WebP, step the quality down while over the byte cap (FILE_THUMBNAILS.md, "The decode and the encode").

// Runs in image-worker.ts. The decoder and canvas are passed in so the stepping and the checks run in node with fakes;
// the real ones (createImageBitmap, OffscreenCanvas) are exercised by the e2e spec in the real offscreen document.

import { isPictureSide, PICTURE_BOUNDS, THUMB_QUALITIES, type ThumbDrawRequest } from "./files-thumb-serve";
import { bytesToB64 } from "../contract/bytes-b64";

/** What `drawThumb` throws, and the worker answers, when no quality brings a picture under its bytes. */
export const OVER_CAP = "over the byte cap at every quality";

/** A decoded picture: its size and a way to free it. */
export interface DrawBitmap { width: number; height: number; close(): void }
/** The slice of an OffscreenCanvas the drawing uses. */
export interface DrawCanvas {
    getContext(kind: "2d"): { drawImage(img: DrawBitmap, x: number, y: number, w: number, h: number): void } | null;
    convertToBlob(opts: { type: string; quality: number }): Promise<{ size: number; type: string; arrayBuffer(): Promise<ArrayBuffer> }>;
}
/** What drawing needs from its realm. */
export interface DrawRealm {
    decode: (blob: Blob, opts: { resizeWidth: number; resizeHeight: number; resizeQuality: "medium" }) => Promise<DrawBitmap>;
    canvas: (w: number, h: number) => DrawCanvas;
}

/** The worker's own realm: `createImageBitmap` and `OffscreenCanvas`. */
export const workerDrawRealm = (): DrawRealm => ({
    decode: (blob, opts) => createImageBitmap(blob, opts),
    canvas: (w, h) => new OffscreenCanvas(w, h) as unknown as DrawCanvas,
});

/**
 * One picture: a WebP data URL within the bytes and the side of the kind the request names (a tile when it names none).
 * @param req the file's bytes and the size the header fitted
 * @param realm the decoder and canvas
 * @returns the picture; throws when it cannot be drawn within the bounds
 */
export async function drawThumb(req: ThumbDrawRequest, realm: DrawRealm): Promise<{ image: string; width: number; height: number }> {
    const kind = req.kind === "image" ? "image" : "tile", { side, maxBytes } = PICTURE_BOUNDS[kind];
    if (!isPictureSide(req.width, kind) || !isPictureSide(req.height, kind)) throw new Error("bad size");
    const bitmap = await realm.decode(new Blob([req.bytes]), { resizeWidth: req.width, resizeHeight: req.height, resizeQuality: "medium" });
    try {
        // The decoder was asked for the fitted size, so this holds for an honest decoder; it stays as the guard that nothing
        // past the side is drawn whatever the decoder returns. A body larger than its header is bounded by the host's cap.
        if (bitmap.width > side || bitmap.height > side || bitmap.width < 1 || bitmap.height < 1) throw new Error("decoded past the side");
        const canvas = realm.canvas(bitmap.width, bitmap.height);
        const g = canvas.getContext("2d");
        if (!g) throw new Error("no 2d context");
        g.drawImage(bitmap, 0, 0, bitmap.width, bitmap.height);
        for (const quality of THUMB_QUALITIES) {
            const blob = await canvas.convertToBlob({ type: "image/webp", quality });
            if (blob.type !== "image/webp") throw new Error("not encoded as WebP");
            if (blob.size > maxBytes) continue;
            return { image: `data:image/webp;base64,${bytesToB64(new Uint8Array(await blob.arrayBuffer()))}`, width: bitmap.width, height: bitmap.height };
        }
        throw new Error(OVER_CAP);
    } finally { bitmap.close(); }
}
