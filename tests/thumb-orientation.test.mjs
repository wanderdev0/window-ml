// thumb-orientation.test.mjs — files.thumbnail's EXIF orientation read (image-header.ts), the box fitted to the turned
// size, the whole-buffer transfer, and the admission cap that bounds how many file buffers the server holds at once
// (files-thumb-serve.ts). The red-team rows for the same server are redteam-files-thumb-serve.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";

import { imageHeader } from "../src/session/image-header.ts";
import { filesThumbServer, THUMB_QUEUE_MAX, THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";

const u16be = (n) => [(n >>> 8) & 255, n & 255];
const u16le = (n) => [n & 255, (n >>> 8) & 255];
const u32be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const EXIF = [0x45, 0x78, 0x69, 0x66, 0, 0];

/** The TIFF block of an EXIF segment: byte order, 42, IFD0 at `ifdAt`, then `entries` 12-byte entries. */
function tiff({ le = true, ifdAt = 8, entries = [], count = entries.length }) {
    const w16 = le ? u16le : u16be, w32 = le ? u32le : u32be;
    const out = [...(le ? [0x49, 0x49] : [0x4d, 0x4d]), ...w16(42), ...w32(ifdAt)];
    while (out.length < ifdAt) out.push(0);
    out.push(...w16(count));
    for (const e of entries) out.push(...w16(e.tag), ...w16(e.type), ...w32(1), ...w16(e.value), 0, 0);
    out.push(0, 0, 0, 0);
    return out;
}
/** A JPEG: SOI, one APP1 carrying `app1` (its payload), then a SOF0 claiming `w`×`h`. */
function jpeg(w, h, app1, { lenOverride } = {}) {
    const seg = app1 ? [0xff, 0xe1, ...u16be(lenOverride ?? app1.length + 2), ...app1] : [];
    return Uint8Array.from([0xff, 0xd8, ...seg, 0xff, 0xc0, ...u16be(17), 8, ...u16be(h), ...u16be(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
}
const orient = (v, opts = {}) => [...EXIF, ...tiff({ entries: [{ tag: 0x0112, type: 3, value: v }], ...opts })];

// --- the orientation a JPEG's EXIF states ---

test("thumbnail header: the EXIF orientation is read in both byte orders, beside the frame size", () => {
    assert.deepEqual(imageHeader(jpeg(4000, 3000, orient(6))), { format: "jpeg", width: 4000, height: 3000, orientation: 6 });
    assert.deepEqual(imageHeader(jpeg(4000, 3000, orient(8, { le: false }))), { format: "jpeg", width: 4000, height: 3000, orientation: 8 });
    assert.deepEqual(imageHeader(jpeg(4000, 3000, orient(1))), { format: "jpeg", width: 4000, height: 3000, orientation: 1 });
    // other tags before it are skipped
    const two = [...EXIF, ...tiff({ entries: [{ tag: 0x010f, type: 2, value: 0 }, { tag: 0x0112, type: 3, value: 5 }] })];
    assert.equal(imageHeader(jpeg(10, 20, two)).orientation, 5);
});

test("thumbnail header: no EXIF, or EXIF with no orientation, carries no orientation and the same size", () => {
    assert.deepEqual(imageHeader(jpeg(640, 480)), { format: "jpeg", width: 640, height: 480 });
    assert.deepEqual(imageHeader(jpeg(640, 480, [...EXIF, ...tiff({ entries: [{ tag: 0x010f, type: 2, value: 0 }] })])), { format: "jpeg", width: 640, height: 480 });
    // an APP1 that is XMP, not EXIF
    assert.deepEqual(imageHeader(jpeg(640, 480, [...Array.from("http://ns", (c) => c.charCodeAt(0)), 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13])), { format: "jpeg", width: 640, height: 480 });
});

test("thumbnail header: a hostile EXIF block is ignored, never read past, and the frame size still stands", () => {
    const cases = {
        "a value of 0": orient(0),
        "a value of 9": orient(9),
        "a value of 65535": orient(65535),
        "the wrong type (LONG)": [...EXIF, ...tiff({ entries: [{ tag: 0x0112, type: 4, value: 6 }] })],
        "IFD0 offset past the segment": [...EXIF, ...tiff({ ifdAt: 8, entries: [] }).slice(0, 4), ...u32le(0xfffffff0), 0, 0],
        "IFD0 offset of 2^32-1": [...EXIF, 0x49, 0x49, ...u16le(42), ...u32le(0xffffffff), 0, 0],
        "an entry count far past the segment": [...EXIF, ...tiff({ entries: [{ tag: 0x0112, type: 3, value: 6 }], count: 65535 }).slice(0, -16)],
        "not 42 after the byte order": [...EXIF, 0x49, 0x49, ...u16le(43), ...u32le(8), ...u16le(1), ...u16le(0x0112), ...u16le(3), ...u32le(1), ...u16le(6), 0, 0],
        "a byte order that is neither": [...EXIF, 0x49, 0x4d, ...u16le(42), ...u32le(8), ...u16le(1), ...u16le(0x0112), ...u16le(3), ...u32le(1), ...u16le(6), 0, 0],
        "the signature cut short": [...EXIF.slice(0, 4)],
    };
    for (const [why, app1] of Object.entries(cases)) {
        const h = imageHeader(jpeg(300, 200, app1));
        assert.deepEqual(h, { format: "jpeg", width: 300, height: 200 }, why);
    }
    // the orientation entry lies past the segment's stated end (the segment says it is shorter than its bytes)
    const full = orient(6);
    const cut = imageHeader(jpeg(300, 200, full, { lenOverride: 2 + 6 + 8 + 2 + 6 }));
    assert.equal(cut?.orientation, undefined, "an entry past the segment's own length is not read");
});

test("thumbnail header: an EXIF block cut off by the end of the bytes held is no orientation and no size", () => {
    const whole = jpeg(300, 200, orient(6));
    for (let n = 4; n < whole.length - 9; n += 3) {
        const h = imageHeader(whole.subarray(0, n));
        assert.equal(h, null, `cut at ${n}`);
    }
});

// --- the server: the box fitted to the turned size, the buffer transferred whole, admission ---

/** One in-memory file behind a channel shaped like the files reader's, every open and dispose counted. */
function fileChannel(data, counts = { open: 0, dispose: 0 }) {
    return () => {
        counts.open++;
        return {
            setSession() {},
            async stat() { return { kind: "file", hidden: false, size: data.length, mtimeMs: 1 }; },
            async open() { return { fd: 3, size: data.length }; },
            async read(_fd, pos, len, dest) { const part = data.subarray(pos, pos + len); dest.set(part); return part.length; },
            async close() {},
            dispose() { counts.dispose++; },
        };
    };
}

test("thumbnail server: a JPEG turned a quarter is drawn into the turned box, and its source size is the turned one", async () => {
    const data = jpeg(4000, 3000, orient(6));
    let asked;
    const server = filesThumbServer({ open: fileChannel(data), draw: async (req) => { asked = req; return { image: "data:image/webp;base64,AAAA", width: req.width, height: req.height }; } });
    const r = await server.thumbnail("h", "agent/photo.jpg");
    assert.equal(asked.width, 120);
    assert.equal(asked.height, 160);
    assert.deepEqual(r.ok.source, { width: 3000, height: 4000, format: "jpeg" });
    // orientation 5 (transposed) turns a quarter too: its box is the turned one
    const transposed = filesThumbServer({ open: fileChannel(jpeg(4000, 3000, orient(5))), draw: async (req) => { asked = req; return { image: "data:image/webp;base64,AAAA", width: req.width, height: req.height }; } });
    await transposed.thumbnail("h", "agent/photo.jpg");
    assert.deepEqual([asked.width, asked.height], [120, 160]);
    // orientation 3 (a half turn) keeps the box
    const flat = filesThumbServer({ open: fileChannel(jpeg(4000, 3000, orient(3))), draw: async (req) => { asked = req; return { image: "data:image/webp;base64,AAAA", width: req.width, height: req.height }; } });
    await flat.thumbnail("h", "agent/photo.jpg");
    assert.deepEqual([asked.width, asked.height], [160, 120]);
});

test("thumbnail server: the file's buffer is handed to the drawing whole, with no second copy, when the read filled it", async () => {
    const data = jpeg(40, 30);
    let asked;
    const server = filesThumbServer({ open: fileChannel(data), draw: async (req) => { asked = req; return { image: "data:image/webp;base64,AAAA", width: 1, height: 1 }; } });
    await server.thumbnail("h", "agent/a.jpg");
    assert.equal(asked.bytes.byteLength, data.length);
    assert.deepEqual(new Uint8Array(asked.bytes), data);
});

test("thumbnail server: past the queue plus the one in flight, a request is busy before any channel opens, and admission frees on every answer", async () => {
    const counts = { open: 0, dispose: 0 };
    const releases = [];
    const server = filesThumbServer({
        open: fileChannel(jpeg(40, 30), counts),
        draw: () => new Promise((resolve) => releases.push(() => resolve({ image: "data:image/webp;base64,AAAA", width: 1, height: 1 }))),
    });
    const held = Array.from({ length: THUMB_QUEUE_MAX + 1 }, () => server.thumbnail("h", "agent/a.jpg"));
    while (releases.length < THUMB_QUEUE_MAX + 1) await new Promise((r) => setImmediate(r));
    const over = await server.thumbnail("h", "agent/a.jpg");
    assert.deepEqual(over, { fail: "unavailable", message: THUMB_SENTENCE.busy });
    assert.equal(counts.open, THUMB_QUEUE_MAX + 1, "the refused request opened no channel");
    for (const r of releases) r();
    for (const r of await Promise.all(held)) assert.ok(r.ok, "every admitted request is answered");
    assert.equal(counts.dispose, counts.open, "every channel is disposed");
    // admission is free again: a refusal, a failure and a picture each release their place
    const again = filesThumbServer({ open: fileChannel(jpeg(40, 30)), draw: async () => { throw new Error("worker gone"); } });
    for (let i = 0; i < THUMB_QUEUE_MAX + 4; i++) assert.equal((await again.thumbnail("h", "agent/a.jpg")).message, THUMB_SENTENCE.notDrawn);
});
