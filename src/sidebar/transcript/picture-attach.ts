// picture-attach.ts — what a composer attaches for a picture file: the file's own data URL, a PNG drawn from it, or why not.

import { pageRaster, rasterRefusal, withDecoded, type Raster } from "../../raster";

/** What the composer says of a picture the browser cannot draw. */
export const pictureUndrawnNote = (name: string): string => `${name} was left out: this browser cannot draw it.`;

/** What the composer says of a picture over the size a picture may be. */
export const pictureTooLargeNote = (name: string): string => `${name} was left out: it is too large as a picture.`;

/**
 * What to attach for a picture file. A PNG, JPEG, GIF or WebP is attached as it is; any other picture is drawn at its
 * natural size and attached as a PNG, which keeps only the one frame drawn of an animated file. The file is only ever
 * decoded as an image.
 * @param url the file as a data URL
 * @param name the file's name, for the sentence
 * @param raster where the image and the canvas come from
 * @returns the data URL to attach, or why nothing is
 */
export async function attachablePicture(url: string, name: string, raster: Raster = pageRaster): Promise<{ url: string } | { why: string }> {
    const refusal = rasterRefusal(url);
    if (refusal === null) return { url };
    if (refusal === "size") return { why: pictureTooLargeNote(name) };
    try {
        const png = await withDecoded(raster, url, "the picture did not decode", (img) => {
            const canvas = raster.canvas(img.width, img.height);
            canvas.getContext("2d")!.drawImage(img.source, 0, 0);
            return raster.encode(canvas);
        });
        // A canvas that cannot be encoded answers `data:,`, which is no picture.
        const drawn = rasterRefusal(png);
        if (drawn === null) return { url: png };
        return { why: drawn === "size" ? pictureTooLargeNote(name) : pictureUndrawnNote(name) };
    } catch {
        return { why: pictureUndrawnNote(name) };
    }
}
