// raster.ts — the image seam under the vision helpers: decode a data URL, draw on a canvas, encode a PNG, in a page or in the worker.

// The crop, overlay, grid, letterbox and stitch helpers draw the same way wherever they run; only where an image and a
// canvas come from differs. A page has `Image`, `document.createElement("canvas")` and `toDataURL`; the service worker
// has none of those, and has `createImageBitmap`, `OffscreenCanvas` and `convertToBlob` instead. A helper takes a
// `Raster` (defaulting to `pageRaster`) and goes through it for those three things, so one drawing body serves both.
// The PNG BYTES the two encoders produce differ; the decoded pixels do not (tests/e2e/raster.spec.mjs).

import { b64ToBytes, bytesToB64 } from "./contract/bytes-b64";
import { imageMime } from "./sw/body-read";
import { PAGE_TABLE_CAPS } from "./table/page-table-caps";

/**
 * THE check for a picture a transcript or an export may draw from a value: a png, jpeg, gif or webp `data:` URL in clean
 * base64, no longer than a page's step image may be, whose first bytes are one of those four formats'. Anything else
 * (an http(s) URL, an SVG, another data URL, a non-string, markup labelled as a PNG) is null, so nothing is drawn and
 * nothing is fetched. The declared type and the bytes may name two different formats of the four: a browser draws by the bytes.
 * @param v the value
 * @returns the URL itself, or null
 */
export function rasterDataUrl(v: unknown): string | null {
    if (typeof v !== "string" || v.length > PAGE_TABLE_CAPS.html) return null;
    if (!/^data:image\/(?:png|jpe?g|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/i.test(v)) return null;
    const from = v.indexOf(",") + 1;
    const head = b64ToBytes(v.slice(from, from + 16));   // 12 bytes: the longest of the four signatures (WebP's)
    return head && DRAWN_MIMES.has(imageMime(head) ?? "") ? v : null;
}

/** The formats `rasterDataUrl` lets through, by the media type their bytes name. */
const DRAWN_MIMES = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);

/** The drawing calls a helper may make, which a page canvas's 2D context and an OffscreenCanvas's both provide. */
export type Raster2D = CanvasState & CanvasDrawImage & CanvasImageData & CanvasRect & CanvasText & CanvasTextDrawingStyles
    & CanvasFillStrokeStyles & CanvasPathDrawingStyles & CanvasDrawPath & CanvasPath;

/** A decoded image: what to hand `drawImage`, its size in pixels, and `close()` to free it once drawn. */
export interface RasterImage {
    readonly source: CanvasImageSource;
    readonly width: number;
    readonly height: number;
    close(): void;
}

/** A canvas to draw on: a page `<canvas>` or an `OffscreenCanvas`. */
export interface RasterCanvas {
    width: number;
    height: number;
    getContext(type: "2d", options?: CanvasRenderingContext2DSettings): Raster2D | null;
}

/** How `Raster.encode` writes: PNG by default, JPEG when a smaller lossy copy is wanted. */
export interface RasterEncode { type?: "image/png" | "image/jpeg"; quality?: number }

/** Where images and canvases come from, and how a canvas becomes a PNG data URL. */
export interface Raster {
    /** Decode an image data URL. Rejects when it is not an image. */
    decode(dataUrl: string): Promise<RasterImage>;
    /** A blank `w`×`h` canvas. */
    canvas(w: number, h: number): RasterCanvas;
    /** The canvas as a `data:image/png;base64,…` URL, or as `opts.type` at `opts.quality` (0..1, lossy types only). */
    encode(c: RasterCanvas, opts?: RasterEncode): Promise<string>;
}

/** The page's raster: `Image`, a document `<canvas>` and `toDataURL`, as every vision helper drew before the seam. */
export const pageRaster: Raster = {
    decode: (dataUrl) => new Promise((resolve, reject) => {
        const img = new Image();
        img.onload = () => resolve({ source: img, width: img.naturalWidth, height: img.naturalHeight, close: () => {} });
        img.onerror = () => reject(new Error("the image did not decode"));
        img.src = dataUrl;
    }),
    canvas: (w, h) => {
        const c = document.createElement("canvas");
        c.width = w; c.height = h;
        return c as unknown as RasterCanvas;
    },
    encode: async (c, opts) => (c as unknown as HTMLCanvasElement).toDataURL(opts?.type ?? "image/png", opts?.quality),
};

/** The service worker's raster: `createImageBitmap` over the data URL's bytes, an `OffscreenCanvas`, `convertToBlob`. */
export const workerRaster: Raster = {
    decode: async (dataUrl) => {
        const bitmap = await createImageBitmap(await (await fetch(dataUrl)).blob());
        return { source: bitmap, width: bitmap.width, height: bitmap.height, close: () => bitmap.close() };
    },
    canvas: (w, h) => new OffscreenCanvas(w, h) as unknown as RasterCanvas,
    encode: async (c, opts) => {
        const type = opts?.type ?? "image/png";
        const blob = await (c as unknown as OffscreenCanvas).convertToBlob({ type, quality: opts?.quality });
        return `data:${type};base64,${bytesToB64(new Uint8Array(await blob.arrayBuffer()))}`;
    },
};

/**
 * Decode `dataUrl` through `raster`, run `draw` on it, and free the image whatever `draw` does. A decode failure
 * rejects with `loadError`, the sentence each helper has always given for an image it could not load.
 */
export async function withDecoded<T>(raster: Raster, dataUrl: string, loadError: string, draw: (img: RasterImage) => T | Promise<T>): Promise<T> {
    let img: RasterImage;
    try { img = await raster.decode(dataUrl); } catch { throw new Error(loadError); }
    try { return await draw(img); } finally { img.close(); }
}
