// thumb-image-header.test.mjs — the header reads behind files.thumbnail (image-header.ts): the claimed size of each format, the bounds of the EXIF orientation read, and what the server calls a non-raster image.

import { test } from "node:test";
import assert from "node:assert/strict";

import { imageHeader } from "../src/session/image-header.ts";
import { filesThumbServer, THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";

const u16be = (n) => [(n >>> 8) & 255, n & 255];
const u16le = (n) => [n & 255, (n >>> 8) & 255];
const u32be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const ascii = (s) => [...s].map((c) => c.charCodeAt(0));
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];

const png = (w, h) => Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, ...u32be(13), ...ascii("IHDR"), ...u32be(w), ...u32be(h)]);
const gif = (w, h) => Uint8Array.from([...ascii("GIF89a"), ...u16le(w), ...u16le(h)]);
/** A BMP with a 40-byte DIB header; `h` may be negative (top-down). */
const bmp = (w, h) => Uint8Array.from([...ascii("BM"), ...u32le(100), 0, 0, 0, 0, ...u32le(54), ...u32le(40), ...u32le(w), ...u32le(h >>> 0)]);
/** A lossy WebP whose frame header holds the raw 16-bit words `w` and `h` (the top two bits are the scale). */
const webpLossy = (w, h) => Uint8Array.from([...ascii("RIFF"), ...u32le(22), ...ascii("WEBP"), ...ascii("VP8 "), ...u32le(10), 0, 0, 0, 0x9d, 0x01, 0x2a, ...u16le(w), ...u16le(h)]);
const sof = (w, h) => [0xff, 0xc0, ...u16be(17), 8, ...u16be(h), ...u16be(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1];
const entry12 = (tag, type, value, w16, w32) => [...w16(tag), ...w16(type), ...w32(1), ...w16(value), 0, 0];

// --- a header that claims no size, or a cut one, is no image ---

test("thumbnail header: a PNG, GIF or BMP claiming a width or height of zero is not an image", () => {
    assert.deepEqual(imageHeader(png(30, 20)), { format: "png", width: 30, height: 20 });
    assert.deepEqual(imageHeader(gif(30, 20)), { format: "gif", width: 30, height: 20 });
    assert.deepEqual(imageHeader(bmp(30, 20)), { format: "bmp", width: 30, height: 20 });
    for (const [name, make] of [["png", png], ["gif", gif], ["bmp", bmp]]) {
        assert.equal(imageHeader(make(0, 20)), null, `${name} width 0`);
        assert.equal(imageHeader(make(30, 0)), null, `${name} height 0`);
    }
});

test("thumbnail header: a GIF cut one byte short of its size fields is not read", () => {
    assert.equal(imageHeader(gif(30, 20).subarray(0, 9)), null);
    assert.deepEqual(imageHeader(gif(30, 20).subarray(0, 10)), { format: "gif", width: 30, height: 20 });
});

// --- the size each format states ---

test("thumbnail header: a top-down BMP (negative height) reports the height as a positive count", () => {
    assert.deepEqual(imageHeader(bmp(30, -20)), { format: "bmp", width: 30, height: 20 });
});

test("thumbnail header: a lossy WebP's scale bits are not part of its width and height", () => {
    assert.deepEqual(imageHeader(webpLossy(100, 80)), { format: "webp", width: 100, height: 80 });
    assert.deepEqual(imageHeader(webpLossy(0x4000 | 100, 0xc000 | 80)), { format: "webp", width: 100, height: 80 });
});

// --- the bounds of the EXIF read ---

/** A JPEG whose APP1 holds `payload` and says it is `len` bytes (default: exactly), then `after` raw bytes, then a SOF0. */
function rawJpeg(payload, { len = payload.length + 2, after = [] } = {}) {
    return Uint8Array.from([0xff, 0xd8, 0xff, 0xe1, ...u16be(len), ...payload, ...after, ...sof(300, 200)]);
}

test("thumbnail header: an IFD entry that runs past the end of the APP1 segment is not read, even when the bytes after it would say 6", () => {
    // Big-endian, one entry of which only the first 6 bytes sit inside the segment. The next segment is a COM whose
    // marker and length bytes (ff fe 00 06) sit exactly where the entry's value would be read from: 00 06 = 6.
    const payload = [...EXIF, 0x4d, 0x4d, ...u16be(42), ...u32be(8), ...u16be(1), ...u16be(0x0112), ...u16be(3), ...u16be(0)];
    const com = [0xff, 0xfe, 0x00, 0x06, 0, 0, 0, 0];
    const h = imageHeader(rawJpeg(payload, { after: com }));
    assert.deepEqual(h, { format: "jpeg", width: 300, height: 200 });
    // the same entry whole and inside its segment reads
    const whole = [...EXIF, 0x4d, 0x4d, ...u16be(42), ...u32be(8), ...u16be(1), ...entry12(0x0112, 3, 6, u16be, u32be), 0, 0, 0, 0];
    assert.equal(imageHeader(rawJpeg(whole)).orientation, 6);
});

test("thumbnail header: a byte-order mark that is neither II nor MM carries no orientation, even when its 42 reads big-endian", () => {
    const body = [...u16be(42), ...u32be(8), ...u16be(1), ...entry12(0x0112, 3, 6, u16be, u32be), 0, 0, 0, 0];
    assert.equal(imageHeader(rawJpeg([...EXIF, 0x4d, 0x4d, ...body])).orientation, 6);
    assert.deepEqual(imageHeader(rawJpeg([...EXIF, 0x58, 0x58, ...body])), { format: "jpeg", width: 300, height: 200 });
});

test("thumbnail header: the orientation is read from any IFD entry, not only the first few", () => {
    for (const before of [4, 5, 9]) {
        const entries = [];
        for (let k = 0; k < before; k++) entries.push(...entry12(0x010f, 2, 0, u16le, u32le));
        entries.push(...entry12(0x0112, 3, 6, u16le, u32le));
        const payload = [...EXIF, 0x49, 0x49, ...u16le(42), ...u32le(8), ...u16le(before + 1), ...entries, 0, 0, 0, 0];
        assert.equal(imageHeader(rawJpeg(payload)).orientation, 6, `after ${before} other entries`);
    }
});

// --- what the server calls a header it cannot read ---

function serveOnce(data) {
    const open = () => ({
        setSession() {},
        async stat() { return { kind: "file", hidden: false, size: data.length, mtimeMs: 1 }; },
        async open() { return { fd: 3, size: data.length }; },
        async read(_fd, pos, len, dest) { const part = data.subarray(pos, pos + len); dest.set(part); return part.length; },
        async close() {},
        dispose() {},
    });
    return filesThumbServer({ open, draw: async () => { throw new Error("must not be drawn"); } }).thumbnail("h", "agent/x");
}

test("thumbnail server: an image type that is not one of the five rasters (an icon) is unsupported, not a header with no size", async () => {
    const ico = Uint8Array.from([0, 0, 1, 0, 1, 0, 16, 16, 0, 0, 1, 0, 32, 0, 0, 0, 0, 0, 22, 0, 0, 0]);
    assert.deepEqual(await serveOnce(ico), { fail: "unsupported", message: THUMB_SENTENCE.noRaster });
    // SVG is text: named as no image at all, so it is refused the same way
    assert.deepEqual(await serveOnce(Uint8Array.from(ascii('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"/>'))), { fail: "unsupported", message: THUMB_SENTENCE.noRaster });
    // a raster format whose header names no size is the other refusal
    assert.deepEqual(await serveOnce(png(0, 20)), { fail: "invalid", message: THUMB_SENTENCE.noSize });
});
