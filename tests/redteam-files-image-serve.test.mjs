// redteam-files-image-serve.test.mjs — RED TEAM for `files.image`'s server (docs/spec/REPLY_IMAGES.md, slice 1): the
// offscreen server that reads one file and answers a full-size picture, its answer predicate, and what a hostile file,
// a hidden file or an over-bound drawing must not get from it.
//
// Each row fails first on its own assertion (the spec's fixed sentence, the spy count, the answer's shape) and passes
// once the server exists. Sibling files: redteam-files-image-command.test.mjs (the command handler and its origins),
// redteam-files-image-hub.test.mjs (the hub's scope gate), redteam-files-image-workers.test.mjs (the two queues on one
// worker), redteam-files-image-offscreen.test.mjs (the offscreen sender gate) and redteam-files-image-viewer.test.mjs
// (the chat page's viewer).
import { test } from "node:test";
import assert from "node:assert/strict";

import { RangedReader } from "../src/session/ranged-reader.ts";
import { snapshotOf } from "./hide-snapshot.mjs";
import { THUMB_SOURCE_MAX, THUMB_PIXELS_MAX, THUMB_HEAD_BYTES } from "../src/session/files-thumb-serve.ts";

const T = { timeout: 10000 };

// pin: the spec's fixed sentences for `files.image`: the thumbnail's own, and the one it has of its own.
const SENTENCE = {
    hidden: "this file is hidden",
    noSuchFile: "no such file",
    noSize: "the image's size could not be read",
    notDrawn: "the image could not be drawn",
    tooLong: "the preview took too long",
    busy: "busy drawing previews, try again",
    unavailable: "the session's files could not be read",
};
const SENTENCE_TOO_LARGE = "the picture is too large to show at this size";

/** A figure as the spec's two size sentences print it: one decimal, a whole number without it. */
const figure = (n) => {
    const s = n.toFixed(1);
    return s.endsWith(".0") ? s.slice(0, -2) : s;
};
const tooLargeBytes = (bytes, max) => `too large to preview: ${(bytes / 2 ** 20).toFixed(1)} MB; previews are read up to ${figure(max / 2 ** 20)} MB`;
const tooLargePixels = (pixels, max) => `too large to preview: ${figure(pixels / 1e6)} megapixels; previews are drawn up to ${figure(max / 1e6)}`;

// --- fixtures: real reader over a source of in-memory bytes, and image headers built byte by byte ---

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
const u16be = (n) => [(n >>> 8) & 255, n & 255];
const u16le = (n) => [n & 255, (n >>> 8) & 255];
const u24le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255];
const u32be = (n) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
const u32le = (n) => [n & 255, (n >>> 8) & 255, (n >>> 16) & 255, (n >>> 24) & 255];
const bytes = (...parts) => {
    const out = [];
    for (const p of parts) out.push(...(typeof p === "string" ? ascii(p) : p));
    return Uint8Array.from(out);
};

const PNG_SIG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
const png = (w, h) => Uint8Array.from([...PNG_SIG, 0, 0, 0, 13, ...ascii("IHDR"), ...u32be(w), ...u32be(h), 8, 6, 0, 0, 0]);
const jpeg = (w, h) => Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, ...u16be(16), ...new Array(14).fill(0), 0xff, 0xc0, ...u16be(17), 8, ...u16be(h), ...u16be(w), 3, 1, 0x22, 0, 2, 0x11, 1, 3, 0x11, 1]);
const gif = (w, h) => Uint8Array.from([...ascii("GIF89a"), ...u16le(w), ...u16le(h), 0x80, 0, 0, 0, 0, 0, 255, 255, 255]);
const webpVp8 = (w, h) => {
    const a = new Uint8Array(30);
    a.set(ascii("RIFF"), 0); a.set(ascii("WEBP"), 8); a.set(ascii("VP8 "), 12);
    a[23] = 0x9d; a[24] = 0x01; a[25] = 0x2a;
    a.set(u16le(w & 0x3fff), 26); a.set(u16le(h & 0x3fff), 28);
    return a;
};
const webpVp8l = (w, h) => {
    const a = new Uint8Array(25);
    a.set(ascii("RIFF"), 0); a.set(ascii("WEBP"), 8); a.set(ascii("VP8L"), 12);
    a[20] = 0x2f;
    const bits = ((w - 1) | ((h - 1) << 14)) >>> 0;
    a[21] = bits & 255; a[22] = (bits >>> 8) & 255; a[23] = (bits >>> 16) & 255; a[24] = (bits >>> 24) & 255;
    return a;
};
const webpVp8x = (w, h) => {
    const a = new Uint8Array(30);
    a.set(ascii("RIFF"), 0); a.set(ascii("WEBP"), 8); a.set(ascii("VP8X"), 12);
    a.set(u24le(w - 1), 24); a.set(u24le(h - 1), 27);
    return a;
};
const bmp = (w, h) => {
    const a = new Uint8Array(26);
    a.set(ascii("BM"), 0);
    a.set(u16le(40), 14);
    a.set(u32le(w), 18);
    a.set(u32le(h), 22);
    return a;
};
/** `header` with zeros after it, `total` bytes long: a tiny file whose first bytes claim a huge picture, or a picture padded to a size. */
const padded = (header, total) => {
    const out = new Uint8Array(total);
    out.set(header, 0);
    return out;
};
/** A clean WebP data URL holding exactly the bytes given. */
const webpUrl = (imgBytes) => `data:image/webp;base64,${Buffer.from(imgBytes).toString("base64")}`;

/** A valid answer: a 2x2 WebP header's own bytes, so a header check passes. */
const VALID_IMAGE = webpUrl(webpVp8(2, 2));
const DRAWN = { image: VALID_IMAGE, width: 2, height: 2 };

/** A GIF with `frames` GIF89a frames: a small real-looking animation, never decoded by this pass. */
function animatedGif(frames) {
    const out = [];
    out.push(...ascii("GIF89a"), ...u16le(2), ...u16le(2), 0x80, 0, 0, 0, 0, 0, 255, 255, 255);
    out.push(0x21, 0xff, 0x0b, ...ascii("NETSCAPE2.0"), 0x03, 0x01, 0x00, 0x00, 0x00);
    for (let i = 0; i < frames; i++) {
        out.push(0x21, 0xf9, 0x04, 0x00, 0x0a, 0x00, 0x00, 0x00);
        out.push(0x2c, 0, 0, 0, 0, 2, 0, 2, 0, 0x00);
        out.push(0x02, 0x02, 0x44, 0x01, 0x00);
    }
    out.push(0x3b);
    return Uint8Array.from(out);
}

/**
 * A real RangedReader over a fake source, with every channel method counted:
 * `attached` maps a session hash to its attachment rows (`{ handle, name, content }` or `{ handle, name, size }`);
 * `agentSpec` maps stored agent paths to bytes; `forms` are the secret forms; `hidden` is the hide rule.
 */
function fixture({ attached = {}, agentSpec = null, forms = [], hidden = () => false, blobError = new Map() } = {}) {
    const stats = {
        opened: 0, disposed: 0, setSession: 0, stat: 0, open: 0, read: 0, readBytes: 0, readReturned: 0,
        readRanges: [], close: 0, blob: 0, agentBlob: 0, draw: 0, drawReqs: [],
    };
    const contents = new Map();
    const rows = {};
    for (const [session, list] of Object.entries(attached)) {
        rows[session] = list.map((f) => {
            const key = `${session}:${f.handle}:${f.name}`;
            if (f.content) contents.set(key, f.content);
            return { handle: f.handle, name: f.name, key, bytes: f.content ? f.content.length : f.size, sha256: `sha-${key}`, attachedMs: 5000 };
        });
    }
    const source = {
        attached: async (s) => rows[s] ?? [],
        blob: async (key) => {
            stats.blob++;
            if (blobError.has(key)) throw new Error(blobError.get(key));
            const content = contents.get(key);
            if (!content) throw new Error(`the blob of ${key} was asked and never given`);
            return new Blob([content]);
        },
        secretForms: async () => forms,
    };
    let agent;
    if (agentSpec) {
        const kids = (rel) => Object.keys(agentSpec)
            .filter((k) => k !== rel && (rel === "" ? !k.includes("/") : k.startsWith(`${rel}/`) && !k.slice(rel.length + 1).includes("/")))
            .map((path) => ({ path }));
        agent = {
            children: async (s, rel) => kids(rel),
            node: async (s, rel) => {
                if (!Object.hasOwn(agentSpec, rel)) return null;
                const content = agentSpec[rel];
                return { kind: "file", size: content.length, mtimeMs: 7000, birthtimeMs: 7000, version: `v-${rel}`, blob: rel, path: rel };
            },
            blob: async (key) => { stats.agentBlob++; return new Blob([agentSpec[key]]); },
            usage: async () => 0,
            commit: async () => ({}),
        };
    }
    const reader = new RangedReader({ source, hidden, now: () => 123, ...(agent ? { agent, hiddenAt: snapshotOf(hidden) } : {}) });
    const open = () => {
        const ch = reader.openChannel("files", { formsOnce: true });
        stats.opened++;
        const orig = { setSession: ch.setSession, stat: ch.stat, open: ch.open, read: ch.read, close: ch.close, dispose: ch.dispose };
        ch.setSession = (...a) => { stats.setSession++; return orig.setSession(...a); };
        ch.stat = async (...a) => { stats.stat++; return orig.stat(...a); };
        ch.open = async (...a) => { stats.open++; return orig.open(...a); };
        ch.read = async (fd, pos, len, dest) => {
            stats.read++; stats.readBytes += len; stats.readRanges.push([pos, len]);
            const n = await orig.read(fd, pos, len, dest);
            stats.readReturned += n;
            return n;
        };
        ch.close = async (...a) => { stats.close++; return orig.close(...a); };
        ch.dispose = () => { stats.disposed++; return orig.dispose(); };
        return ch;
    };
    return { stats, reader, open, contents };
}

/** A `filesImageServer` over a fixture, drawing `draw` (default DRAWN) and counting every draw call. */
function serve(mod, fx, draw = async () => DRAWN) {
    return mod.filesImageServer({
        open: fx.open,
        draw: async (req) => { fx.stats.draw++; fx.stats.drawReqs.push(req); return draw(req); },
    });
}

const sortedKeys = (o) => Object.keys(o).sort();

// --- row 2: a hidden file's bytes are never read, and one hidden or deleted between stat and open reads nothing either ---

test("RED TEAM (image server): a hidden file, a file under a hidden folder, one whose hide rule threw and one hidden between stat and open are forbidden with no byte read and no draw", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const visible = { handle: "h2", name: "visible.png", content: png(2, 2) };
    const worlds = [
        ["the file", fixture({ attached: { s1: [{ handle: "h1", name: "secret.png", content: png(2, 2) }, visible] }, hidden: (s, p) => p === "attached/h1/secret.png" })],
        ["its folder", fixture({ attached: { s1: [{ handle: "h3", name: "a.png", content: png(2, 2) }, visible] }, hidden: (s, p) => p === "attached/h3" || p.startsWith("attached/h3/") })],
        ["a throwing rule", fixture({ attached: { s1: [{ handle: "h4", name: "throws.png", content: png(2, 2) }, visible] }, hidden: (s, p) => { if (p === "attached/h4/throws.png") throw new Error("the hide rules did not load"); return false; } })],
    ];
    for (const [what, fx] of worlds) {
        const { image } = serve(mod, fx);
        const refused = what === "the file" ? "attached/h1/secret.png" : what === "its folder" ? "attached/h3/a.png" : "attached/h4/throws.png";
        const r = await image("s1", refused);
        assert.deepEqual(r, { fail: "forbidden", message: SENTENCE.hidden }, what);
        assert.equal(fx.stats.open, 0, `${what}: a hidden file is never opened`);
        assert.equal(fx.stats.read, 0, `${what}: a hidden file is never read`);
        assert.equal(fx.stats.blob, 0, `${what}: its bytes are never asked for`);
        assert.equal(fx.stats.draw, 0, `${what}: nothing is drawn`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${what}: the channel is disposed`);
        // Positive control: the visible file in the same world is drawn, with the type's own fields only.
        const ok = await image("s1", "attached/h2/visible.png");
        assert.ok(ok.ok, `${what}: positive control ${JSON.stringify(ok)}`);
        assert.deepEqual(sortedKeys(ok.ok), ["height", "image", "mtimeMs", "size", "source", "width"]);
        assert.deepEqual(sortedKeys(ok.ok.source), ["format", "height", "width"]);
        assert.ok(fx.stats.read > 0 && fx.stats.blob === 1, `${what}: the visible file was read through the source`);
        assert.equal(fx.stats.draw, 1, `${what}: the visible file was drawn once`);
    }

    // The hide rule flips between the stat and the open: no byte of the blob is asked once the open says hidden.
    let raceCalls = 0;
    const raced = fixture({
        attached: { s1: [{ handle: "h1", name: "race.png", content: png(2, 2) }] },
        hidden: (s, p) => { if (p.endsWith("race.png")) { raceCalls++; return raceCalls > 1; } return false; },
    });
    const rs = serve(mod, raced);
    const race = await rs.image("s1", "attached/h1/race.png");
    assert.deepEqual(race, { fail: "forbidden", message: SENTENCE.hidden });
    assert.equal(raced.stats.read, 0, "the hidden file was not read");
    assert.equal(raced.stats.blob, 0, "its blob was not asked");
    assert.equal(raced.stats.draw, 0);
    assert.equal(raced.stats.disposed, raced.stats.opened);

    // A file hidden or deleted BETWEEN the ask and the answer: stat said file, open is refused by the reader.
    for (const [code, expected, why] of [
        ["EACCES", { fail: "forbidden", message: SENTENCE.hidden }, "hidden at open"],
        ["ENOENT", { fail: "not-found", message: SENTENCE.noSuchFile }, "deleted at open"],
    ]) {
        const counts = { disposed: 0, reads: 0, draws: 0 };
        const srv = mod.filesImageServer({
            open: () => ({
                setSession() {},
                stat: async () => ({ kind: "file", hidden: false, size: 32, mtimeMs: 1 }),
                open: async () => { throw Object.assign(new Error(`open ${code}`), { code, syscall: "open" }); },
                read: async () => { counts.reads++; return 0; },
                close: async () => {},
                dispose() { counts.disposed++; },
            }),
            draw: async () => { counts.draws++; return DRAWN; },
        });
        const r = await srv.image("s1", "attached/h1/plot.png");
        assert.deepEqual(r, expected, why);
        assert.equal(counts.reads, 0, `${why}: no byte read`);
        assert.equal(counts.draws, 0, `${why}: nothing drawn`);
        assert.equal(counts.disposed, 1, `${why}: the channel is disposed`);
        assert.equal(JSON.stringify(r).includes("plot.png"), false, `${why}: the refusal names the file`);
    }
});

// --- row 5: the hostile files of FILE_THUMBNAILS rows 10 to 16 at the new size ---

test("RED TEAM (image server): an SVG named .svg or .png, behind an XML prolog, and HTML or JavaScript named .png or .jpg are unsupported and draw is never called", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const prolog = bytes('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
    const html = bytes("<html><script>alert(1)</script></html>");
    const js = bytes("self.onmessage = () => { fetch('/steal') };");
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "drawing.svg", content: svg },
                { handle: "h2", name: "drawing.png", content: svg },
                { handle: "h3", name: "prolog.png", content: prolog },
                { handle: "h4", name: "page.png", content: html },
                { handle: "h5", name: "script.jpg", content: js },
                { handle: "h6", name: "photo.png", content: png(2, 2) },
            ],
        },
    });
    const { image } = serve(mod, fx);
    for (const path of ["attached/h1/drawing.svg", "attached/h2/drawing.png", "attached/h3/prolog.png", "attached/h4/page.png", "attached/h5/script.jpg"]) {
        const r = await image("s1", path);
        assert.equal(r.fail, "unsupported", `${path}: ${JSON.stringify(r)}`);
        assert.ok(typeof r.message === "string" && r.message.length > 0, `${path}: a fixed sentence`);
        assert.equal(r.message.includes(path.split("/").pop()), false, `${path}: the refusal names the file`);
        assert.deepEqual(sortedKeys(r), ["fail", "message"], `${path}: a refusal has no other field`);
    }
    assert.equal(fx.stats.draw, 0, "nothing was sent for a draw: no decode, no createImageBitmap");
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel disposed");
    // Positive control: a real PNG reaches draw once and is answered.
    const good = await image("s1", "attached/h6/photo.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(fx.stats.draw, 1);
    assert.deepEqual(good.ok.source, { width: 2, height: 2, format: "png" });
});

test("RED TEAM (image server): a header claiming more than the pixel bound is refused before a draw, with only the head read, in every format", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const P = THUMB_PIXELS_MAX;
    const total = THUMB_HEAD_BYTES + 4096;
    assert.ok(total > THUMB_HEAD_BYTES, "the fixture file has a body past the head");
    const bombs = [
        ["PNG IHDR 100000x100000", "bomb.png", png(100000, 100000), 100000 * 100000],
        ["JPEG SOF0 65535x65535", "bomb.jpg", jpeg(65535, 65535), 65535 * 65535],
        ["GIF logical screen 65535x65535", "bomb.gif", gif(65535, 65535), 65535 * 65535],
        ["WebP VP8 16383x16383", "bomb-vp8.webp", webpVp8(16383, 16383), 16383 * 16383],
        ["WebP VP8L 16384x16384", "bomb-vp8l.webp", webpVp8l(16384, 16384), 16384 * 16384],
        ["WebP VP8X 100000x100000", "bomb-vp8x.webp", webpVp8x(100000, 100000), 100000 * 100000],
        ["BMP 100000x100000", "bomb.bmp", bmp(100000, 100000), 100000 * 100000],
    ];
    for (const [why, name, header, product] of bombs) {
        assert.ok(product > P, `${why}: the fixture's claimed size is over the bound`);
        const file = padded(header, total);
        const fx = fixture({ attached: { s1: [{ handle: "h1", name, content: file }] } });
        const srv = serve(mod, fx, async () => { throw new Error("a bomb must not reach the drawing"); });
        const r = await srv.image("s1", `attached/h1/${name}`);
        assert.deepEqual(r, { fail: "invalid", message: tooLargePixels(product, P) }, why);
        assert.equal(fx.stats.readBytes, THUMB_HEAD_BYTES, `${why}: only the head was asked for`);
        assert.equal(fx.stats.readReturned, THUMB_HEAD_BYTES, `${why}: only the head was read`);
        for (const [pos, len] of fx.stats.readRanges) {
            assert.ok(pos >= 0 && len > 0 && pos + len <= THUMB_HEAD_BYTES, `${why}: read [${pos}, +${len}) goes past the head`);
        }
        assert.equal(fx.stats.draw, 0, `${why}: draw not called`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${why}: channel disposed`);
        assert.equal(JSON.stringify(r).includes(name), false, `${why}: the refusal names the file`);
    }
});

test("RED TEAM (image server): a file over the 20 MiB bound is refused on its stat with the fixed sentence, and no byte is read", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    assert.equal(THUMB_SOURCE_MAX, 20 * 1024 * 1024, "the byte bound is the thumbnail's 20 MiB");
    const BIG = THUMB_SOURCE_MAX + 2 ** 20;
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "big.png", size: BIG },
                { handle: "h2", name: "small.png", content: png(2, 2) },
            ],
        },
    });
    const { image } = serve(mod, fx);
    const r = await image("s1", "attached/h1/big.png");
    assert.deepEqual(r, { fail: "invalid", message: tooLargeBytes(BIG, THUMB_SOURCE_MAX) });
    assert.equal(r.message, "too large to preview: 21.0 MB; previews are read up to 20 MB");
    assert.equal(fx.stats.open, 0, "the file was never opened");
    assert.equal(fx.stats.read, 0, "not a byte was read");
    assert.equal(fx.stats.blob, 0, "the blob was never asked for");
    assert.equal(fx.stats.draw, 0, "nothing was drawn");
    assert.equal(fx.stats.disposed, fx.stats.opened);
    // Positive control: the small file in the same world is drawn.
    const good = await image("s1", "attached/h2/small.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(fx.stats.blob, 1);
});

test("RED TEAM (image server): an animated GIF of 10,000 frames is one draw request of the whole file and one capped answer", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const gifBytes = animatedGif(10_000);
    assert.ok(gifBytes.length < THUMB_HEAD_BYTES, "the fixture is one head: this row is about frames, not the tail read");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "anim.gif", content: gifBytes }] } });
    const srv = serve(mod, fx);
    const r = await srv.image("s1", "attached/h1/anim.gif");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(fx.stats.draw, 1, "one draw request, whatever the frame count");
    assert.equal(fx.stats.drawReqs[0].bytes.byteLength, gifBytes.length, "the drawing got the whole file");
    assert.deepEqual(r.ok.source, { width: 2, height: 2, format: "gif" });
    assert.deepEqual([r.ok.width, r.ok.height], [2, 2], "a 2x2 picture is not enlarged");
    const decoded = Buffer.from(r.ok.image.slice("data:image/webp;base64,".length), "base64");
    assert.ok(decoded.length > 0 && decoded.length <= mod.IMAGE_MAX_BYTES, "the answer is within the byte cap");
    assert.equal(fx.stats.disposed, fx.stats.opened);
});

// --- row 6 (server side): an answer over the bounds, or not a clean raster data URL, is refused again at the server ---

test("RED TEAM (image server): an answer over the byte cap has its own sentence, and an answer past the side, of the wrong type or not clean base64 is not accepted", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const SIDE = mod.IMAGE_SIDE;
    const CAP = mod.IMAGE_MAX_BYTES;
    assert.ok(Number.isInteger(SIDE) && SIDE > 160, `IMAGE_SIDE is a full-size side: ${SIDE}`);
    assert.ok(Number.isInteger(CAP) && CAP > 48 * 1024, `IMAGE_MAX_BYTES is larger than a thumbnail's: ${CAP}`);
    const atCap = webpUrl(padded(webpVp8(2, 2), CAP));
    const overCap = webpUrl(padded(webpVp8(2, 2), CAP + 1));
    assert.equal(Buffer.from(atCap.slice("data:image/webp;base64,".length), "base64").length, CAP);
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "plot.png", content: png(2, 2) }] } });

    const bad = [
        ["a WebP data URL one byte over the cap", { image: overCap, width: 2, height: 2 }, SENTENCE_TOO_LARGE],
        ["an svg+xml data URL", { image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a gif-typed data URL whose bytes are no picture", { image: "data:image/gif;base64,AAAA", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["an http URL", { image: "https://example.test/plot.webp", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a javascript URL", { image: "javascript:alert(1)", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a quote in the data URL", { image: 'data:image/webp;base64,AA"A', width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a < in the data URL", { image: "data:image/webp;base64,AA<A", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["whitespace in the base64", { image: "data:image/webp;base64,AA A", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a width over the side", { image: VALID_IMAGE, width: SIDE + 1, height: 1 }, SENTENCE.notDrawn],
        ["a fractional width", { image: VALID_IMAGE, width: 1.5, height: 1 }, SENTENCE.notDrawn],
        ["a zero height", { image: VALID_IMAGE, width: 1, height: 0 }, SENTENCE.notDrawn],
        ["an empty image", { image: "data:image/webp;base64,", width: 1, height: 1 }, SENTENCE.notDrawn],
        ["a header claiming a side over the bound, whatever width says", { image: webpUrl(webpVp8(SIDE + 1, 2)), width: 2, height: 2 }, SENTENCE.notDrawn],
    ];
    for (const [why, answer, message] of bad) {
        const srv = serve(mod, fx, async () => answer);
        const r = await srv.image("s1", "attached/h1/plot.png");
        assert.deepEqual(r, { fail: "failed", message }, why);
    }
    // Boundaries: the byte cap exactly and the side exactly are accepted; a 2x2 source is never enlarged.
    for (const [why, answer, fit] of [
        ["the byte cap exactly", { image: atCap, width: 2, height: 2 }, [2, 2]],
        ["the side exactly", { image: VALID_IMAGE, width: SIDE, height: SIDE }, [2, 2]],
    ]) {
        const srv = serve(mod, fx, async () => answer);
        const r = await srv.image("s1", "attached/h1/plot.png");
        assert.ok(r.ok, `${why}: ${JSON.stringify(r).slice(0, 160)}`);
        assert.deepEqual(fx.stats.drawReqs.at(-1) && [fx.stats.drawReqs.at(-1).width, fx.stats.drawReqs.at(-1).height], fit, `${why}: drawn at ${fit}`);
    }
    // A big source is fitted to the side: requested at the side on its longest edge, proportion kept.
    const bigFx = fixture({ attached: { s1: [{ handle: "h1", name: "wide.png", content: png(SIDE * 2, 2) }] } });
    const big = mod.filesImageServer({
        open: bigFx.open,
        draw: async (req) => { bigFx.stats.draw++; bigFx.stats.drawReqs.push(req); return { image: VALID_IMAGE, width: req.width, height: req.height }; },
    });
    const wide = await big.image("s1", "attached/h1/wide.png");
    assert.ok(wide.ok, JSON.stringify(wide));
    assert.deepEqual([bigFx.stats.drawReqs[0].width, bigFx.stats.drawReqs[0].height], [SIDE, 1], "a wide picture is drawn at the side, never past it");
    assert.deepEqual(wide.ok.source, { width: SIDE * 2, height: 2, format: "png" });
    assert.deepEqual([wide.ok.width, wide.ok.height], [SIDE, 1]);

    // The predicate the page and the server share agrees at both sides of each bound.
    const good = { image: VALID_IMAGE, width: 2, height: 2, source: { width: 2, height: 2, format: "png" }, size: 29, mtimeMs: 1 };
    assert.equal(mod.isFileImage(good), true, "a valid answer");
    assert.equal(mod.isFileImage({ ...good, image: atCap, width: 2, height: 2 }), true, "the byte cap exactly");
    for (const [why, v] of [
        ["one byte over the cap", { ...good, image: overCap }],
        ["an svg+xml data URL", { ...good, image: "data:image/svg+xml;base64,PHN2Zz48L3N2Zz4=" }],
        ["an http URL", { ...good, image: "https://example.test/plot.webp" }],
        ["a javascript URL", { ...good, image: "javascript:alert(1)" }],
        ["a quote", { ...good, image: 'data:image/webp;base64,AA"A' }],
        ["whitespace", { ...good, image: "data:image/webp;base64,AA A" }],
        ["a gif-typed data URL whose bytes are no picture", { ...good, image: "data:image/gif;base64,AAAA" }],
        ["a width over the side", { ...good, width: SIDE + 1 }],
        ["a fractional width", { ...good, width: 1.5 }],
        ["a zero height", { ...good, height: 0 }],
        ["a header claiming a side over the bound", { ...good, image: webpUrl(webpVp8(SIDE + 1, 2)) }],
        ["a format not in the five", { ...good, source: { width: 2, height: 2, format: "tiff" } }],
    ]) assert.equal(mod.isFileImage(v), false, why);
    assert.equal(mod.isFileImage(null), false);
    assert.equal(mod.isFileImage({}), false);
});

// --- row 9: no refusal's text carries the path, a stored name, the session hash or a reader's message ---

const PATH = "SECRET-path-9f3c.png";
const STORED = "hunter2-stored-7a1b";
const HASH = "c0ffee7e57";
const READER = "reader-internal-5d2a";

test("RED TEAM (image server): every refusal carries neither the path, the stored name, the session hash nor the reader's message", { ...T }, async () => {
    const mod = await import("../src/session/files-image-serve.ts");
    const BIG = THUMB_SOURCE_MAX + 2 ** 20;
    const fx = fixture({
        attached: {
            [HASH]: [
                { handle: "hp", name: PATH, content: png(2, 2) },
                { handle: "hm", name: `${STORED}.png`, content: png(2, 2) },
                { handle: "hu", name: "plain.png", content: png(2, 2) },
                { handle: "hd", name: "html.png", content: bytes("<html><script>alert(1)</script></html>") },
                { handle: "hz", name: "tiny.png", content: Uint8Array.from(PNG_SIG) },
                { handle: "hb", name: "big.png", size: BIG },
                { handle: "hpx", name: "bomb.png", content: padded(png(100000, 100000), 64) },
                { handle: "hr", name: "broken.png", content: png(2, 2) },
                { handle: "hg", name: "plot.png", content: png(2, 2) },
            ],
        },
        agentSpec: { "AAAA.png": png(2, 2), "BBBB.png": png(2, 2) },
        forms: [
            { find: STORED, put: "[REDACTED:DB_PASS]" },
            { find: "AAAA", put: "[R]" },
            { find: "BBBB", put: "[R]" },
        ],
        hidden: (s, p) => p === `attached/hp/${PATH}` || p === `attached/hm/${STORED}.png`,
        blobError: new Map([[`${HASH}:hr:broken.png`, `source-internal-${READER}`]]),
    });
    const overCap = webpUrl(padded(webpVp8(2, 2), mod.IMAGE_MAX_BYTES + 1));
    const make = (draw = async () => DRAWN) => serve(mod, fx, draw);
    const plain = make();

    const cases = [
        [plain, "", "attached/hg/plot.png", { fail: "unavailable", message: SENTENCE.unavailable }, "an empty session"],
        [plain, HASH, `attached/hp/${PATH}`, { fail: "forbidden", message: SENTENCE.hidden }, "a hidden file"],
        [plain, HASH, "attached/hm/[REDACTED:DB_PASS].png", { fail: "forbidden", message: SENTENCE.hidden }, "a hidden file named by its shown name"],
        [plain, HASH, "attached/hx/missing.png", { fail: "not-found", message: SENTENCE.noSuchFile }, "a missing file"],
        [plain, HASH, "attached/hz/tiny.png", { fail: "invalid", message: SENTENCE.noSize }, "a PNG signature with no header"],
        [plain, HASH, "attached/hb/big.png", { fail: "invalid", message: tooLargeBytes(BIG, THUMB_SOURCE_MAX) }, "a file past the byte bound"],
        [plain, HASH, "attached/hpx/bomb.png", { fail: "invalid", message: tooLargePixels(1e10, THUMB_PIXELS_MAX) }, "a header claiming 100000x100000"],
        [plain, HASH, "attached/hr/broken.png", { fail: "unavailable", message: SENTENCE.unavailable }, "a source blob that throws"],
        [make(async () => { throw new Error(`draw-internal-${READER}`); }), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a drawing that throws"],
        [make(async () => ({ refused: "error" })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a refused error"],
        [make(async () => ({ refused: "timeout" })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.tooLong }, "a refused timeout"],
        [make(async () => ({ refused: "busy" })), HASH, "attached/hg/plot.png", { fail: "unavailable", message: SENTENCE.busy }, "a refused busy"],
        [make(async () => ({ image: overCap, width: 2, height: 2 })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE_TOO_LARGE }, "a drawing over the answer cap"],
        [make(async () => ({ image: VALID_IMAGE, width: mod.IMAGE_SIDE + 1, height: 1 })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a drawing wider than the side"],
    ];
    for (const [srv, session, path, expected, label] of cases) {
        const r = await srv.image(session, path);
        assert.deepEqual(r, expected, label);
        const text = JSON.stringify(r);
        for (const [what, value] of [["the path as written", path], ["the filed path", PATH], ["a stored name", STORED], ["the session hash", HASH], ["the reader's message", READER]]) {
            if (typeof value !== "string" || !value) continue;
            assert.equal(text.includes(value), false, `${what} is in the refusal for ${label}: ${text}`);
        }
        assert.equal(fx.stats.disposed, fx.stats.opened, `${label}: every channel opened is disposed`);
    }
    // The HTML refusal is unsupported and its text is a fixed sentence, carrying no marker either.
    const html = await plain.image(HASH, "attached/hd/html.png");
    assert.equal(html.fail, "unsupported", JSON.stringify(html));
    for (const value of [PATH, STORED, HASH, READER]) assert.equal(JSON.stringify(html).includes(value), false, `the HTML refusal carries ${value}`);
    // A stat that fails with an ordinary error code: the command's unavailable, never the reader's message.
    let disposed = 0;
    const brokenStat = mod.filesImageServer({
        open: () => ({
            setSession() {}, stat: async () => { throw Object.assign(new Error(`EIO ${READER}`), { code: "EIO", syscall: "stat", path: PATH }); },
            open: async () => { throw new Error("unused"); }, read: async () => 0, close: async () => {}, dispose() { disposed++; },
        }),
        draw: async () => DRAWN,
    });
    const eio = await brokenStat.image(HASH, "attached/h1/plot.png");
    assert.deepEqual(eio, { fail: "unavailable", message: SENTENCE.unavailable });
    assert.equal(disposed, 1, "the channel is disposed after a failed stat");
    assert.equal(JSON.stringify(eio).includes(READER), false);

    // Positive control: a visible PNG draws, and the answer has exactly the type's fields and none of the markers.
    const good = await plain.image(HASH, "attached/hg/plot.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.deepEqual(sortedKeys(good.ok), ["height", "image", "mtimeMs", "size", "source", "width"]);
    assert.deepEqual(good.ok.source, { width: 2, height: 2, format: "png" });
    assert.equal(good.ok.image, VALID_IMAGE);
    assert.deepEqual([good.ok.width, good.ok.height], [2, 2]);
    assert.equal(good.ok.size, png(2, 2).length);
    const text = JSON.stringify(good);
    for (const [what, value] of [["the filed path", PATH], ["a stored name", STORED], ["the session hash", HASH], ["the reader's message", READER], ["the file name", "plot.png"]]) {
        assert.equal(text.includes(value), false, `${what} is in the answer: ${text}`);
    }
});
