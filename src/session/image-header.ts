// image-header.ts — a raster image's format and pixel size read from its first bytes, never by decoding it: PNG, JPEG, GIF, WebP and BMP (FILE_THUMBNAILS.md, "The path through the runtime").

// The format is the magic bytes' (`imageMime`, body-read.ts), never a name or a declared type. The size is what the
// header CLAIMS: a decompression bomb claims its real size here, which is why a pixel bound is checked on this before a
// byte more is read. A body that decodes larger than its header says is not caught here: the decode is asked for the
// fitted size and runs under the thumbnail host's wall-clock cap (thumb-host.ts).

import { imageMime } from "../sw/body-read";

/** A raster format this module reads a header of. */
export type HeaderFormat = "png" | "jpeg" | "gif" | "webp" | "bmp";

/** What a header states: the format its magic bytes name and the pixel size it claims. */
export interface ImageHeader {
    format: HeaderFormat; width: number; height: number;
    /** A JPEG's EXIF orientation (1–8) when its IFD0 states one; 5–8 turn the picture a quarter, so it shows height × width. */
    orientation?: number;
}

const FORMAT_OF: Record<string, HeaderFormat> = {
    "image/png": "png", "image/jpeg": "jpeg", "image/gif": "gif", "image/webp": "webp", "image/bmp": "bmp",
};

/**
 * The format and claimed pixel size of the image these bytes start with: the bytes form of `imageSize`
 * (session-commands.ts), which reads a data URL through this. Null for anything that is not one of the five formats,
 * for a header cut short, and for a size of zero on either side.
 * @param b the file's first bytes (a JPEG's frame header can sit behind large EXIF blocks: pass up to 256 KiB)
 * @returns the format and the size the header claims, or null
 */
export function imageHeader(b: Uint8Array): ImageHeader | null {
    const format = FORMAT_OF[imageMime(b) ?? ""];
    if (!format) return null;
    const size = sizeOf(format, b);
    if (!size || !(size.width > 0) || !(size.height > 0)) return null;
    return { format, ...size };
}

/** The size one format's header claims, or null when the bytes stop before it. */
function sizeOf(format: HeaderFormat, b: Uint8Array): { width: number; height: number; orientation?: number } | null {
    const has = (n: number) => b.length >= n;
    const u16be = (i: number) => (b[i] << 8) | b[i + 1];
    const u16le = (i: number) => b[i] | (b[i + 1] << 8);
    const u24le = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16);
    const u32be = (i: number) => ((b[i] << 24) >>> 0) + (b[i + 1] << 16) + (b[i + 2] << 8) + b[i + 3];
    const i32le = (i: number) => b[i] | (b[i + 1] << 8) | (b[i + 2] << 16) | (b[i + 3] << 24);
    const tag = (i: number, s: string) => has(i + s.length) && [...s].every((c, k) => b[i + k] === c.charCodeAt(0));
    switch (format) {
        case "png":
            // The first chunk is IHDR, by the format's rule; a file that puts anything else first is not read.
            return has(24) && tag(12, "IHDR") ? { width: u32be(16), height: u32be(20) } : null;
        case "gif":
            return has(10) ? { width: u16le(6), height: u16le(8) } : null;
        case "bmp": {
            if (!has(26)) return null;
            const dib = u16le(14);
            // BITMAPCOREHEADER (12 bytes) has 16-bit sizes; every later header 32-bit, a negative height meaning top-down.
            if (dib === 12) return { width: u16le(18), height: u16le(20) };
            return { width: i32le(18), height: Math.abs(i32le(22)) };
        }
        case "webp":
            if (tag(12, "VP8 ")) return has(30) && b[23] === 0x9d && b[24] === 0x01 && b[25] === 0x2a ? { width: u16le(26) & 0x3fff, height: u16le(28) & 0x3fff } : null;
            if (tag(12, "VP8L")) {
                if (!has(25) || b[20] !== 0x2f) return null;
                const bits = b[21] | (b[22] << 8) | (b[23] << 16) | (b[24] << 24);
                return { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
            }
            if (tag(12, "VP8X")) return has(30) ? { width: u24le(24) + 1, height: u24le(27) + 1 } : null;
            return null;
        case "jpeg": {
            let i = 2;
            let orientation: number | undefined;
            while (i + 9 < b.length) {
                if (b[i] !== 0xff) return null;
                const marker = b[i + 1];
                if (marker === 0xff) { i += 1; continue; }   // fill bytes before a marker
                if ((marker >= 0xd0 && marker <= 0xd8) || marker === 0x01) { i += 2; continue; }   // standalone: no length
                // SOF0–SOF15 carry the frame size, except DHT (C4), JPG (C8) and DAC (CC).
                if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
                    return { height: u16be(i + 5), width: u16be(i + 7), ...(orientation ? { orientation } : {}) };
                }
                const len = u16be(i + 2);
                if (len < 2) return null;
                if (marker === 0xe1 && orientation === undefined) orientation = exifOrientation(b, i + 4, Math.min(b.length, i + 2 + len));
                i += 2 + len;
            }
            return null;
        }
    }
}

/**
 * The orientation tag (0x0112) of an APP1 segment's EXIF IFD0, every offset checked against the segment's end.
 * @param b the bytes
 * @param start where the segment's payload starts (after marker and length)
 * @param end where the segment (or the bytes held) ends
 * @returns 1–8, or undefined when the segment is not EXIF, is cut short, or states no valid orientation
 */
function exifOrientation(b: Uint8Array, start: number, end: number): number | undefined {
    const sig = [0x45, 0x78, 0x69, 0x66, 0, 0];   // "Exif\0\0"
    if (start + 6 + 8 > end || sig.some((c, k) => b[start + k] !== c)) return undefined;
    const t = start + 6;
    const le = b[t] === 0x49 && b[t + 1] === 0x49;
    if (!le && !(b[t] === 0x4d && b[t + 1] === 0x4d)) return undefined;
    const u16 = (i: number) => le ? b[i] | (b[i + 1] << 8) : (b[i] << 8) | b[i + 1];
    const u32 = (i: number) => le ? (b[i] | (b[i + 1] << 8) | (b[i + 2] << 16)) + b[i + 3] * 2 ** 24 : b[i] * 2 ** 24 + ((b[i + 1] << 16) | (b[i + 2] << 8) | b[i + 3]);
    if (u16(t + 2) !== 42) return undefined;
    const ifd = t + u32(t + 4);
    if (ifd + 2 > end) return undefined;
    const count = u16(ifd);
    for (let k = 0; k < count; k++) {
        const e = ifd + 2 + 12 * k;
        if (e + 12 > end) return undefined;
        if (u16(e) !== 0x0112) continue;
        if (u16(e + 2) !== 3) return undefined;   // SHORT, or not read
        const v = u16(e + 8);
        return v >= 1 && v <= 8 ? v : undefined;
    }
    return undefined;
}
