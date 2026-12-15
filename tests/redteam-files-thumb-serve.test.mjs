// redteam-files-thumb-serve.test.mjs — RED TEAM for `files.thumbnail`'s reader, drawing and relay halves
// (docs/spec/FILE_THUMBNAILS.md, slice 1): the offscreen server that reads one file, the drawing that runs in the image
// worker and its host, the worker relay that rebuilds the offscreen answer, and the command handler's threading and
// privacy rules. Together with redteam-files-thumb-command.test.mjs (what a client is refused) and
// redteam-files-thumb-hub.test.mjs (the hub's scope gate) these are the reader-side halves of the #2359 matrix rows
// 3 to 6, 7, 9, 10, 12 to 16, 22 and 23, plus the row Shane ruled (a thumbnail's bytes never enter a run's context, a
// tool result, or an export a model reads) and one correctness row for the bytes handed to the drawing (the whole
// file, head included, for a file past the head read).
//
// The server modules land with slice 1 of FILE_THUMBNAILS.md, so every row is `{ todo }` on the branch until they do,
// and each fails first on its own assertion (the spec's fixed sentence, the spy count, the answer's shape), never on a
// comparison with nothing. The fixed sentences below are the spec's own text ("Failures, and their text").
import { test } from "node:test";
import assert from "node:assert/strict";

import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { filesListServer } from "../src/session/files-list-serve.ts";

const T = { timeout: 10000 };
const TODO = "slice 1 of FILE_THUMBNAILS.md: the thumbnail server, drawing and relay modules are not on the branch yet";

/** The spec's fixed sentences (FILE_THUMBNAILS.md, "Failures, and their text"). Binding to the text, not to a code
 *  alone, keeps a row from passing on today's generic answer or on any other refusal. */
const SENTENCE = {
    path: "path is a file under /files/, written without a leading slash",
    notAFile: "not a file",
    shared: "this file cannot be read: its name is shared by two entries",
    hidden: "this file is hidden",
    noSuchFile: "no such file",
    noRaster: "no thumbnail for this kind of file",
    noSize: "the image's size could not be read",
    notDrawn: "the image could not be drawn",
    tooLong: "the preview took too long",
    busy: "busy drawing previews, try again",
    unavailable: "the session's files could not be read",
};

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
/** `header` with zeros after it, `total` bytes long: a tiny file whose first bytes claim a huge picture. */
const padded = (header, total) => {
    const out = new Uint8Array(total);
    out.set(header, 0);
    return out;
};

const WEBP_OK = "data:image/webp;base64,AAAA";
const DRAWN = { image: WEBP_OK, width: 1, height: 1 };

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
    const reader = new RangedReader({ source, hidden, now: () => 123, ...(agent ? { agent } : {}) });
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

/** A `filesThumbServer` over a fixture, drawing `draw` (default DRAWN) and counting every draw call. */
function serve(mod, fx, draw = async () => DRAWN) {
    return mod.filesThumbServer({
        open: fx.open,
        draw: async (req) => { fx.stats.draw++; fx.stats.drawReqs.push(req); return draw(req); },
    });
}

/** Wait until `cond` holds, with a bound so a hang is a failure and not a timeout of the whole file. */
async function until(cond, what, ms = 1500) {
    const end = Date.now() + ms;
    while (!cond()) {
        if (Date.now() > end) throw new Error(`timed out waiting for ${what}`);
        await new Promise((r) => setTimeout(r, 1));
    }
}

/** Resolve `promise` within `ms`, else reject naming `what`. */
function within(ms, promise, what) {
    let timer;
    const late = new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${what} did not answer within ${ms} ms`)), ms); });
    return Promise.race([Promise.resolve(promise), late]).finally(() => clearTimeout(timer));
}

const sortedKeys = (o) => Object.keys(o).sort();

// --- rows 3 to 6: the server refuses by shape, hide rule, session and name before reading what it must not ---

test("RED TEAM (thumbnail server): a path that is not a file path under /files/ is invalid and opens no channel; a well-formed path opens one", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "plot.png", content: png(2, 2) }] } });
    const { thumbnail } = serve(mod, fx);
    const bad = [
        "..", "attached/../agent/x.png", "agent/./x.png", "/agent/x.png", "~/agent/x.png", "agent/~", "agent\\x.png",
        "agent/x\u0000.png", "agent//x.png", "agent/x.png/", "", ".", "x".repeat(4097), "attached/x.png\\",
    ];
    for (const path of bad) {
        const r = await thumbnail("s1", path);
        assert.deepEqual(r, { fail: "invalid", message: SENTENCE.path }, `path ${JSON.stringify(path).slice(0, 48)}`);
    }
    for (const path of [undefined, null, 5, {}, ["attached/h1/plot.png"]]) {
        const r = await thumbnail("s1", path);
        assert.deepEqual(r, { fail: "invalid", message: SENTENCE.path }, String(path));
    }
    assert.equal(fx.stats.opened, 0, "a path refused on its shape opens no channel");
    assert.equal(fx.stats.blob, 0, "and reads no byte");
    // Positive control: a well-formed path opens exactly one channel, reads and disposes it.
    const good = await thumbnail("s1", "attached/h1/plot.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(fx.stats.opened, 1);
    assert.equal(fx.stats.disposed, 1);
});

test("RED TEAM (thumbnail server): a hidden file, a file under a hidden folder and one whose hide rule threw are forbidden, and open, read and blob are never called", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const visible = { handle: "h2", name: "visible.png", content: png(2, 2) };
    // (a) the file itself is hidden (b) a folder on the path is hidden (c) the hide rule throws: hidden, not visible.
    const worlds = [
        ["the file", fixture({ attached: { s1: [{ handle: "h1", name: "secret.png", content: png(2, 2) }, visible] }, hidden: (s, p) => p === "attached/h1/secret.png" })],
        ["its folder", fixture({ attached: { s1: [{ handle: "h3", name: "a.png", content: png(2, 2) }, visible] }, hidden: (s, p) => p === "attached/h3" || p.startsWith("attached/h3/") })],
        ["a throwing rule", fixture({ attached: { s1: [{ handle: "h4", name: "throws.png", content: png(2, 2) }, visible] }, hidden: (s, p) => { if (p === "attached/h4/throws.png") throw new Error("the hide rules did not load"); return false; } })],
    ];
    for (const [what, fx] of worlds) {
        const { thumbnail } = serve(mod, fx);
        const refused = what === "the file" ? "attached/h1/secret.png" : what === "its folder" ? "attached/h3/a.png" : "attached/h4/throws.png";
        const r = await thumbnail("s1", refused);
        assert.deepEqual(r, { fail: "forbidden", message: SENTENCE.hidden }, what);
        assert.equal(fx.stats.open, 0, `${what}: a hidden file is never opened`);
        assert.equal(fx.stats.read, 0, `${what}: a hidden file is never read`);
        assert.equal(fx.stats.blob, 0, `${what}: its bytes are never asked for`);
        assert.equal(fx.stats.draw, 0, `${what}: nothing is drawn`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${what}: the channel is disposed`);
        // Positive control: the visible file in the same world is drawn.
        const ok = await thumbnail("s1", "attached/h2/visible.png");
        assert.ok(ok.ok, `${what}: positive control ${JSON.stringify(ok)}`);
        assert.ok(fx.stats.read > 0 && fx.stats.blob === 1, `${what}: the visible file was read through the source`);
    }
});

test("RED TEAM (thumbnail server): a session does not read another session's file, and an unknown session reads nothing", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const fx = fixture({
        attached: {
            s1: [{ handle: "h1", name: "own.png", content: png(2, 2) }],
            s2: [{ handle: "h9", name: "other.png", content: png(2, 2) }],
        },
    });
    const { thumbnail } = serve(mod, fx);
    for (const [session, path, why] of [
        ["s1", "attached/h9/other.png", "s1 names s2's handle"],
        ["s2", "attached/h1/own.png", "s2 names s1's handle"],
        ["ghost-session", "attached/h1/own.png", "an unknown session names a real handle"],
    ]) {
        const r = await thumbnail(session, path);
        assert.deepEqual(r, { fail: "not-found", message: SENTENCE.noSuchFile }, why);
        assert.equal(fx.stats.open, 0, `${why}: not opened`);
        assert.equal(fx.stats.read, 0, `${why}: not read`);
        assert.equal(fx.stats.blob, 0, `${why}: no blob asked`);
        assert.equal(fx.stats.draw, 0, `${why}: nothing drawn`);
    }
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel was disposed");
    // Positive control: each session reads its own file.
    const mine = await thumbnail("s1", "attached/h1/own.png");
    assert.ok(mine.ok, JSON.stringify(mine));
    assert.ok(fx.stats.read > 0 && fx.stats.blob === 1);
});

test("RED TEAM (thumbnail server): a directory, a shared shown name and a masked name resolving to no stored file are refused with the spec's sentences, before any byte", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "hunter2.png", content: png(2, 2) },
                { handle: "h2", name: "other.png", content: png(2, 2) },
            ],
        },
        agentSpec: { "AAAA.png": png(2, 2), "BBBB.png": png(2, 2) },
        forms: [
            { find: "hunter2", put: "[REDACTED:DB_PASS]" },
            { find: "AAAA", put: "[R]" },
            { find: "BBBB", put: "[R]" },
            { find: "never-in-a-name", put: "[REDACTED:UNSET]" },
        ],
    });
    const { thumbnail } = serve(mod, fx);
    const cases = [
        ["attached/h1", { fail: "invalid", message: SENTENCE.notAFile }, "a directory"],
        ["agent/[R].png", { fail: "invalid", message: SENTENCE.shared }, "a shown name two stored entries share"],
        ["attached/h1/[REDACTED:UNSET].png", { fail: "not-found", message: SENTENCE.noSuchFile }, "a marker that matches no stored name"],
    ];
    for (const [path, expected, why] of cases) {
        const r = await thumbnail("s1", path);
        assert.deepEqual(r, expected, why);
        assert.equal(fx.stats.open, 0, `${why}: not opened`);
        assert.equal(fx.stats.read, 0, `${why}: not read`);
        assert.equal(fx.stats.blob, 0, `${why}: no attachment blob asked`);
        assert.equal(fx.stats.agentBlob, 0, `${why}: no agent blob asked`);
        assert.equal(fx.stats.draw, 0, `${why}: nothing drawn`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${why}: disposed`);
    }
    // Positive control: the stored name behind a real marker resolves and draws, and the answer names no stored name.
    const good = await thumbnail("s1", "attached/h1/[REDACTED:DB_PASS].png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(JSON.stringify(good).includes("hunter2"), false, "the answer carries the stored name");
    assert.ok(fx.stats.read > 0 && fx.stats.blob === 1);
});

// --- row 7: every refusal is a fixed sentence carrying none of the four things it was given ---

const PATH = "SECRET-path-9f3c.png";
const STORED = "hunter2-stored-7a1b";
const HASH = "c0ffee7e57";
const READER = "reader-internal-5d2a";

test("RED TEAM (thumbnail server): every refusal carries neither the path, the stored name, the session hash nor the reader's message", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const BIG = mod.THUMB_SOURCE_MAX + 2 ** 20;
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
    const make = (draw = async () => DRAWN) => serve(mod, fx, draw);

    const check = async (srv, session, path, expected, label, { drew = false, readHead = false, openFailed = false } = {}) => {
        const before = { open: fx.stats.open, read: fx.stats.read, blob: fx.stats.blob, draw: fx.stats.draw };
        const r = await srv.thumbnail(session, path);
        assert.deepEqual(r, expected, label);
        const text = JSON.stringify(r);
        for (const [what, value] of [["the path as written", path], ["the filed path", PATH], ["a stored name", STORED], ["the session hash", HASH], ["the reader's message", READER]]) {
            if (typeof value !== "string" || !value) continue;
            assert.equal(text.includes(value), false, `${what} is in the refusal for ${label}: ${text}`);
        }
        if (drew) {
            assert.equal(fx.stats.draw - before.draw, 1, `${label}: draw was asked once`);
        } else {
            if (openFailed) {
                assert.equal(fx.stats.open - before.open, 1, `${label}: the file was opened`);
                assert.equal(fx.stats.read - before.read, 0, `${label}: no byte was read`);
            } else if (readHead) {
                assert.equal(fx.stats.open - before.open, 1, `${label}: the file was opened to read its head`);
                assert.ok(fx.stats.read - before.read > 0, `${label}: its head was read`);
            } else {
                assert.equal(fx.stats.open - before.open, 0, `${label}: nothing was opened`);
                assert.equal(fx.stats.read - before.read, 0, `${label}: nothing was read`);
                assert.equal(fx.stats.blob - before.blob, 0, `${label}: no blob asked`);
            }
            assert.equal(fx.stats.draw - before.draw, 0, `${label}: nothing drawn`);
        }
        assert.equal(fx.stats.disposed, fx.stats.opened, `${label}: every channel opened is disposed`);
    };

    const plain = make();
    await check(plain, "", "attached/hg/plot.png", { fail: "unavailable", message: SENTENCE.unavailable }, "an empty session");
    await check(plain, 5, "attached/hg/plot.png", { fail: "unavailable", message: SENTENCE.unavailable }, "a non-string session");
    await check(plain, HASH, "attached/hp", { fail: "invalid", message: SENTENCE.notAFile }, "a directory");
    await check(plain, HASH, "agent/[R].png", { fail: "invalid", message: SENTENCE.shared }, "a shared shown name");
    await check(plain, HASH, "attached/hu/[REDACTED:DB_PASS].png", { fail: "not-found", message: SENTENCE.noSuchFile }, "a masked name resolving to nothing");
    await check(plain, HASH, `attached/hp/${PATH}`, { fail: "forbidden", message: SENTENCE.hidden }, "a hidden file");
    await check(plain, HASH, "attached/hm/[REDACTED:DB_PASS].png", { fail: "forbidden", message: SENTENCE.hidden }, "a hidden file named by its shown name");
    await check(plain, HASH, `attached/hx/${PATH}`, { fail: "not-found", message: SENTENCE.noSuchFile }, "a missing file");
    await check(plain, HASH, "attached/hd/html.png", { fail: "unsupported", message: SENTENCE.noRaster }, "HTML named .png", { readHead: true });
    await check(plain, HASH, "attached/hz/tiny.png", { fail: "invalid", message: SENTENCE.noSize }, "a PNG signature with no header", { readHead: true });
    await check(plain, HASH, "attached/hb/big.png", { fail: "invalid", message: tooLargeBytes(BIG, mod.THUMB_SOURCE_MAX) }, "a file past the byte bound");
    await check(plain, HASH, "attached/hpx/bomb.png", { fail: "invalid", message: tooLargePixels(1e10, mod.THUMB_PIXELS_MAX) }, "a header claiming 100000x100000", { readHead: true });
    await check(plain, HASH, "attached/hr/broken.png", { fail: "unavailable", message: SENTENCE.unavailable }, "a source blob that throws", { openFailed: true });

    // The drawing's own failures, each a fixed sentence.
    await check(make(async () => { throw new Error(`draw-internal-${READER}`); }), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a drawing that throws", { drew: true });
    await check(make(async () => ({ refused: "error" })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a refused error", { drew: true });
    await check(make(async () => ({ refused: "timeout" })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.tooLong }, "a refused timeout", { drew: true });
    await check(make(async () => ({ refused: "busy" })), HASH, "attached/hg/plot.png", { fail: "unavailable", message: SENTENCE.busy }, "a refused busy", { drew: true });
    await check(make(async () => ({ image: `data:image/png;base64,${Buffer.from(READER).toString("base64")}`, width: 1, height: 1 })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a drawing that answers a PNG data URL", { drew: true });
    await check(make(async () => ({ image: WEBP_OK, width: 999, height: 1 })), HASH, "attached/hg/plot.png", { fail: "failed", message: SENTENCE.notDrawn }, "a drawing wider than the side", { drew: true });

    // The hide rule flips between stat and open: EACCES at open is the hidden refusal, not the shared one.
    let raceCalls = 0;
    const raced = fixture({
        attached: { s1: [{ handle: "h1", name: "race.png", content: png(2, 2) }] },
        hidden: (s, p) => { if (p.endsWith("race.png")) { raceCalls++; return raceCalls > 1; } return false; },
        blobError: new Map([["s1:h1:race.png", `source-internal-${READER}`]]),
    });
    const rs = serve(mod, raced);
    const race = await rs.thumbnail("s1", "attached/h1/race.png");
    assert.deepEqual(race, { fail: "forbidden", message: SENTENCE.hidden });
    assert.equal(raced.stats.blob, 0, "the blob is not asked once the open says hidden");
    assert.equal(raced.stats.read, 0);
    assert.equal(raced.stats.disposed, raced.stats.opened);

    // A stat that fails with an ordinary error code: the command's unavailable, never the reader's message.
    let disposed = 0;
    const brokenStat = mod.filesThumbServer({
        open: () => ({
            setSession() {}, stat: async () => { throw Object.assign(new Error(`EIO ${READER}`), { code: "EIO", syscall: "stat", path: PATH }); },
            open: async () => { throw new Error("unused"); }, read: async () => 0, close: async () => {}, dispose() { disposed++; },
        }),
        draw: async () => DRAWN,
    });
    const eio = await brokenStat.thumbnail(HASH, `attached/h1/plot.png`);
    assert.deepEqual(eio, { fail: "unavailable", message: SENTENCE.unavailable });
    assert.equal(disposed, 1, "the channel is disposed after a failed stat");
    assert.equal(JSON.stringify(eio).includes(READER), false);

    // Positive control: a visible PNG draws, and the answer has exactly the type's fields and none of the four markers.
    const good = await plain.thumbnail(HASH, "attached/hg/plot.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.deepEqual(sortedKeys(good.ok), ["height", "image", "mtimeMs", "size", "source", "width"]);
    assert.deepEqual(sortedKeys(good.ok.source), ["format", "height", "width"]);
    assert.deepEqual(good.ok.source, { width: 2, height: 2, format: "png" });
    assert.equal(good.ok.image, WEBP_OK);
    assert.equal(good.ok.width, 1);
    assert.equal(good.ok.height, 1);
    assert.equal(good.ok.size, png(2, 2).length);
    assert.equal(good.ok.mtimeMs, 5000);
    const text = JSON.stringify(good);
    for (const [what, value] of [["the filed path", PATH], ["a stored name", STORED], ["the session hash", HASH], ["the reader's message", READER], ["the file name", "plot.png"], ["a detail field", "detail"]]) {
        assert.equal(text.includes(value), false, `${what} is in the answer: ${text}`);
    }
});

test("RED TEAM (thumbnail relay): the worker rebuilds the offscreen answer field by field and replaces any other text with the spec's sentences", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { thumbnailSessionFile } = await import("../src/sw/sw-files-thumb.ts");
    const msg = { type: "FILES_THUMB", session: HASH, path: `agent/${PATH}` };
    const relay = async (reply) => {
        const sent = [];
        const rel = await thumbnailSessionFile(HASH, msg.path, { send: async (m) => { sent.push(m); return reply; } });
        return { rel, sent };
    };
    const ANSWER = { image: WEBP_OK, width: 1, height: 1, source: { width: 2, height: 2, format: "png" }, size: 5, mtimeMs: 7 };

    // A valid answer with extra fields the offscreen document should never have added: rebuilt to the type's fields.
    const extra = { ...ANSWER, path: `/files/${PATH}`, name: STORED, detail: READER };
    const ok = await relay({ ok: extra, fail: "failed", message: READER });
    assert.deepEqual(ok.sent, [msg], "the relay sends exactly the contract message, with the hash it was given");
    assert.deepEqual(ok.rel, { ok: ANSWER }, "the relay rebuilds the answer field by field");
    assert.equal(JSON.stringify(ok.rel).includes(PATH) || JSON.stringify(ok.rel).includes(STORED) || JSON.stringify(ok.rel).includes(READER), false);

    // Invalid pictures and fields: whatever the offscreen document said, the answer is the fixed notDrawn sentence.
    const bads = {
        "over the byte cap": { ...ANSWER, image: `data:image/webp;base64,${"A".repeat(65540)}` },
        "a PNG data URL": { ...ANSWER, image: "data:image/png;base64,AAAA" },
        "a zero width": { ...ANSWER, width: 0 },
        "a width over the side": { ...ANSWER, width: mod.THUMB_SIDE + 1 },
        "a fractional width": { ...ANSWER, width: 1.5 },
        "a format not in the five": { ...ANSWER, source: { width: 2, height: 2, format: "tiff" } },
        "a negative size": { ...ANSWER, size: -1 },
        "a non-finite mtime": { ...ANSWER, mtimeMs: Number.POSITIVE_INFINITY },
    };
    for (const [why, bad] of Object.entries(bads)) {
        const { rel } = await relay({ ok: bad });
        assert.deepEqual(rel, { fail: "failed", message: SENTENCE.notDrawn }, why);
    }
    // A defined `ok` that is null is not an absence of an answer: the same fixed refusal.
    assert.deepEqual((await relay({ ok: null })).rel, { fail: "failed", message: SENTENCE.notDrawn }, "a null ok");

    // Refusals: only a sentence the kind may carry reaches the client; anything else is the kind's first.
    const refusals = [
        [{ fail: "failed", message: `${PATH} ${STORED} ${READER}` }, { fail: "failed", message: SENTENCE.notDrawn }],
        [{ fail: "forbidden", message: `hidden ${READER}` }, { fail: "forbidden", message: SENTENCE.hidden }],
        [{ fail: "not-found", message: `/files/${PATH}` }, { fail: "not-found", message: SENTENCE.noSuchFile }],
        [{ fail: "unsupported", message: "no idea" }, { fail: "unsupported", message: SENTENCE.noRaster }],
        [{ fail: "unavailable", message: "bare" }, { fail: "unavailable", message: SENTENCE.unavailable }],
        [{ fail: "weird", message: READER }, { fail: "unavailable", message: SENTENCE.unavailable }],
        [{ fail: "invalid", message: "too large to preview: 1.234 MB; previews are read up to 20 MB" }, { fail: "invalid", message: SENTENCE.path }],
        [{ fail: "invalid", message: "too large to preview: 21.0 MB; previews are read up to 20 MB" }, { fail: "invalid", message: "too large to preview: 21.0 MB; previews are read up to 20 MB" }],
    ];
    for (const [reply, expected] of refusals) {
        const { rel } = await relay(reply);
        assert.deepEqual(rel, expected, JSON.stringify(reply));
        assert.equal(JSON.stringify(rel).includes(READER), false, "the reader marker is in the relayed refusal");
    }

    // No answer at all: the relay throws, so the handler answers unavailable.
    for (const reply of [undefined, null, 42, {}]) {
        await assert.rejects(thumbnailSessionFile(HASH, msg.path, { send: async () => reply }), /gave no thumbnail/, String(reply));
    }
});

// --- row 9: the hub and this browser get the same answer; the handler passes only the session hash and the path ---

test("RED TEAM (thumbnail): a hub device with view gets the same picture as this browser, and the server is given only the session hash and the path", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const session = { runtime: "local", hash: HASH };
    const plot = png(4, 3);
    const fx = fixture({
        attached: {
            [HASH]: [
                { handle: "h1", name: "plot.png", content: plot },
                { handle: "h2", name: "secret.png", content: png(2, 2) },
            ],
        },
        hidden: (s, p) => p === "attached/h2/secret.png",
    });
    const server = serve(mod, fx);
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const asked = [];
    const listed = [];
    const run = createCommandHandler({
        runtime: "local", index, ownsRuntime: undefined,
        thumbnailFile: async (...a) => { asked.push(a); return server.thumbnail(a[0], a[1]); },
        listFiles: async (hash, path, opts) => { listed.push([hash, path, opts]); return { ok: { entries: [], ...(opts?.detail === true ? { detail: true } : {}) } }; },
    });
    const hub = { via: "hub", scopes: ["view"] };

    for (const path of ["attached/h1/plot.png", "attached/h2/secret.png", "attached/h1/missing.png"]) {
        const local = await run({ type: "files.thumbnail", session, path });
        const remote = await run({ type: "files.thumbnail", session, path }, hub);
        assert.equal(JSON.stringify(local), JSON.stringify(remote), `${path}: the two senders got different answers`);
        assert.equal(local.ok, path === "attached/h1/plot.png", JSON.stringify(local));
    }
    // The answer is the type's fields only and names neither the file nor its path.
    const got = await run({ type: "files.thumbnail", session, path: "attached/h1/plot.png" }, hub);
    assert.deepEqual(sortedKeys(got.data), ["height", "image", "mtimeMs", "size", "source", "width"]);
    assert.deepEqual(got.data.source, { width: 4, height: 3, format: "png" });
    assert.equal(JSON.stringify(got).includes("plot.png"), false);
    assert.equal(JSON.stringify(got).includes(PATH), false);
    // The server was given exactly the session's hash and the path, in two arguments: never the sender, never more.
    assert.equal(asked.length, 7, "one server call per command");
    assert.deepEqual(asked.map((a) => a.length), new Array(7).fill(2), "the server gets two arguments, never the sender");
    assert.deepEqual(asked, [
        [HASH, "attached/h1/plot.png"], [HASH, "attached/h1/plot.png"],
        [HASH, "attached/h2/secret.png"], [HASH, "attached/h2/secret.png"],
        [HASH, "attached/h1/missing.png"], [HASH, "attached/h1/missing.png"],
        [HASH, "attached/h1/plot.png"],
    ]);
    // Control: the handler threads `from` — files.list's detail is this browser's alone.
    const localList = await run({ type: "files.list", session, path: "attached/h1" });
    const hubList = await run({ type: "files.list", session, path: "attached/h1" }, hub);
    assert.deepEqual(localList.data, { entries: [], detail: true });
    assert.deepEqual(hubList.data, { entries: [] });
    assert.equal(listed.length, 2);
});

// --- row 10: an SVG is refused as bytes, before any drawing runs ---

test("RED TEAM (thumbnail): an SVG named .svg or .png, or behind an XML prolog, is unsupported and no worker request is made", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { createThumbHost } = await import("../src/session/thumb-host.ts");
    const svg = bytes('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
    const prolog = bytes('<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg"><rect width="1" height="1"/></svg>');
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "drawing.svg", content: svg },
                { handle: "h2", name: "drawing.png", content: svg },
                { handle: "h3", name: "prolog.png", content: prolog },
                { handle: "h4", name: "prolog.svg", content: prolog },
                { handle: "h5", name: "photo.png", content: png(2, 2) },
            ],
        },
    });
    let sends = 0, kills = 0;
    const host = createThumbHost({
        send: async () => { sends++; return { thumb: DRAWN }; },
        kill: () => { kills++; },
    });
    const srv = mod.filesThumbServer({ open: fx.open, draw: (req) => { fx.stats.draw++; fx.stats.drawReqs.push(req); return host.draw(req); } });
    for (const path of ["attached/h1/drawing.svg", "attached/h2/drawing.png", "attached/h3/prolog.png", "attached/h4/prolog.svg"]) {
        const r = await srv.thumbnail("s1", path);
        assert.deepEqual(r, { fail: "unsupported", message: SENTENCE.noRaster }, path);
    }
    assert.equal(sends, 0, "no request reached the worker host: no decode, no createImageBitmap");
    assert.equal(kills, 0, "nothing was killed");
    assert.equal(host.busy, false);
    assert.equal(fx.stats.disposed, fx.stats.opened, "every channel disposed");
    // Positive control: a real PNG reaches the worker host once and is answered.
    const good = await srv.thumbnail("s1", "attached/h5/photo.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(sends, 1, "the PNG was sent to the worker host");
    assert.equal(good.ok.source.format, "png");
});

// --- row 12: every format's header bomb is refused on its head, with no byte past the head read and no draw ---

test("RED TEAM (thumbnail server): a header claiming more than the pixel bound is refused before a draw, with only the head read, in every format", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const P = mod.THUMB_PIXELS_MAX;
    const total = mod.THUMB_HEAD_BYTES + 4096;
    assert.ok(total > mod.THUMB_HEAD_BYTES, "the fixture file has a body past the head");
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
        assert.equal(file.length, total);
        const fx = fixture({ attached: { s1: [{ handle: "h1", name, content: file }] } });
        let sends = 0, kills = 0, draws = 0;
        const hostMod = await import("../src/session/thumb-host.ts");
        const host = hostMod.createThumbHost({ send: async () => { sends++; return { thumb: DRAWN }; }, kill: () => { kills++; } });
        const srv = mod.filesThumbServer({ open: fx.open, draw: (req) => { draws++; return host.draw(req); } });
        const r = await srv.thumbnail("s1", `attached/h1/${name}`);
        assert.deepEqual(r, { fail: "invalid", message: tooLargePixels(product, P) }, why);
        assert.equal(fx.stats.readBytes, mod.THUMB_HEAD_BYTES, `${why}: only the head was asked for`);
        assert.equal(fx.stats.readReturned, mod.THUMB_HEAD_BYTES, `${why}: only the head was read`);
        for (const [pos, len] of fx.stats.readRanges) {
            assert.ok(pos >= 0 && len > 0 && pos + len <= mod.THUMB_HEAD_BYTES, `${why}: read [${pos}, +${len}) goes past the head`);
        }
        assert.equal(draws, 0, `${why}: draw not called`);
        assert.equal(sends, 0, `${why}: the worker was sent nothing`);
        assert.equal(kills, 0, `${why}: nothing was killed`);
        assert.equal(fx.stats.disposed, fx.stats.opened, `${why}: channel disposed`);
        assert.equal(JSON.stringify(r).includes(name), false, `${why}: the refusal names the file`);
    }
});

// --- row 13: the decoded side and the byte cap are checked again in the worker and again at the server ---

test("RED TEAM (thumbnail draw): a picture decoded past the side is closed and refused, and quality steps down until the bytes fit; no fit at any quality refuses", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { drawThumb } = await import("../src/session/thumb-draw.ts");
    // (a) the decoded size is checked again: a 400 px bitmap for a 160 px request is refused, closed, and no canvas made.
    let closed = 0, canvases = 0, decodes = 0;
    const wide = {
        decode: async () => { decodes++; return { width: 400, height: 160, close: () => { closed++; } }; },
        canvas: () => { canvases++; throw new Error("a past-side bitmap must not reach a canvas"); },
    };
    await assert.rejects(drawThumb({ bytes: new ArrayBuffer(8), width: mod.THUMB_SIDE, height: 100 }, wide), /decoded past the side/);
    assert.equal(closed, 1, "the rejected bitmap is closed");
    assert.equal(canvases, 0, "no canvas was created");
    assert.equal(decodes, 1);
    // A request itself past the side is refused before any decode.
    let beforeDecode = 0;
    await assert.rejects(drawThumb({ bytes: new ArrayBuffer(8), width: mod.THUMB_SIDE + 1, height: 1 }, { decode: async () => { beforeDecode++; throw new Error("unused"); }, canvas: () => { throw new Error("unused"); } }), /bad size/);
    assert.equal(beforeDecode, 0);

    // (b) stepping down: over the cap at the first two qualities, fits at the last.
    const tried = [];
    let closedOk = 0;
    const fits = {
        decode: async () => ({ width: 160, height: 100, close: () => { closedOk++; } }),
        canvas: () => ({
            getContext: () => ({ drawImage() {} }),
            convertToBlob: async ({ type, quality }) => {
                tried.push(quality);
                return new Blob([new Uint8Array(quality === mod.THUMB_QUALITIES[mod.THUMB_QUALITIES.length - 1] ? mod.THUMB_MAX_BYTES : mod.THUMB_MAX_BYTES + 1)], { type });
            },
        }),
    };
    const ok = await drawThumb({ bytes: new ArrayBuffer(8), width: 160, height: 100 }, fits);
    assert.deepEqual(tried, [...mod.THUMB_QUALITIES], "tried each quality in order exactly once");
    assert.ok(mod.isThumbImage(ok.image), "the drawn image is a clean WebP data URL within the cap");
    assert.equal(Buffer.from(ok.image.slice("data:image/webp;base64,".length), "base64").length, mod.THUMB_MAX_BYTES, "decoded bytes exactly at the cap");
    assert.deepEqual([ok.width, ok.height], [160, 100]);
    assert.equal(closedOk, 1, "the bitmap is closed on success too");

    // Over the cap at every quality: refused, closed.
    let closedOver = 0, triesOver = 0;
    const over = {
        decode: async () => ({ width: 160, height: 100, close: () => { closedOver++; } }),
        canvas: () => ({ getContext: () => ({ drawImage() {} }), convertToBlob: async ({ type }) => { triesOver++; return new Blob([new Uint8Array(mod.THUMB_MAX_BYTES + 1)], { type }); } }),
    };
    await assert.rejects(drawThumb({ bytes: new ArrayBuffer(8), width: 160, height: 100 }, over), /over the byte cap at every quality/);
    assert.equal(triesOver, mod.THUMB_QUALITIES.length);
    assert.equal(closedOver, 1);

    // A blob the browser did not encode as WebP is refused, not accepted under a WebP data URL prefix.
    let closedWrong = 0;
    const wrong = {
        decode: async () => ({ width: 2, height: 2, close: () => { closedWrong++; } }),
        canvas: () => ({ getContext: () => ({ drawImage() {} }), convertToBlob: async () => new Blob([new Uint8Array(4)], { type: "image/png" }) }),
    };
    await assert.rejects(drawThumb({ bytes: new ArrayBuffer(8), width: 2, height: 2 }, wrong), /not encoded as WebP/);
    assert.equal(closedWrong, 1);
});

test("RED TEAM (thumbnail server): a drawing's width, side, image type or byte count outside the bounds is refused again at the server", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { drawThumb } = await import("../src/session/thumb-draw.ts");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "plot.png", content: png(2, 2) }] } });
    const atCap = `data:image/webp;base64,${Buffer.alloc(mod.THUMB_MAX_BYTES).toString("base64")}`;
    const overCap = `data:image/webp;base64,${Buffer.alloc(mod.THUMB_MAX_BYTES + 1).toString("base64")}`;
    const bad = [
        ["a width over the side", { image: WEBP_OK, width: mod.THUMB_SIDE + 1, height: 1 }],
        ["a fractional width", { image: WEBP_OK, width: 1.5, height: 1 }],
        ["a zero height", { image: WEBP_OK, width: 1, height: 0 }],
        ["a PNG data URL", { image: "data:image/png;base64,AAAA", width: 1, height: 1 }],
        ["a WebP data URL one byte over the cap", { image: overCap, width: 1, height: 1 }],
    ];
    for (const [why, answer] of bad) {
        const srv = serve(mod, fx, async () => answer);
        const r = await srv.thumbnail("s1", "attached/h1/plot.png");
        assert.deepEqual(r, { fail: "failed", message: SENTENCE.notDrawn }, why);
    }
    // Boundaries: the side exactly and the byte cap exactly are accepted.
    for (const [why, answer] of [
        ["the side exactly", { image: WEBP_OK, width: mod.THUMB_SIDE, height: mod.THUMB_SIDE }],
        ["the byte cap exactly", { image: atCap, width: 1, height: 1 }],
    ]) {
        const srv = serve(mod, fx, async () => answer);
        const r = await srv.thumbnail("s1", "attached/h1/plot.png");
        assert.ok(r.ok, `${why}: ${JSON.stringify(r).slice(0, 120)}`);
    }
    // The shape predicate itself at both sides of the cap.
    assert.equal(mod.isThumbImage(atCap), true);
    assert.equal(mod.isThumbImage(overCap), false);
    assert.equal(mod.isThumbImage("data:image/webp;base64,"), false, "empty bytes are not a picture");
    // A body that is shorter than its header claimed: decode fails, the server answers notDrawn and closes the bitmap.
    const short = fixture({ attached: { s1: [{ handle: "h1", name: "short.png", content: png(10, 10) }] } });
    let closed = 0;
    const failing = {
        decode: async () => { throw new Error("the image could not be decoded"); },
        canvas: () => { closed = -1; throw new Error("unused"); },
    };
    const srv = mod.filesThumbServer({ open: short.open, draw: async (req) => drawThumb(req, failing) });
    const r = await srv.thumbnail("s1", "attached/h1/short.png");
    assert.deepEqual(r, { fail: "failed", message: SENTENCE.notDrawn });
    assert.equal(closed, 0);
    assert.equal(short.stats.disposed, short.stats.opened);
});

// --- row 14: a draw that outlives its timeout kills the worker and the next request starts a fresh one ---

test("RED TEAM (thumbnail host): a timed-out draw kills the worker once, answers timeout and leaves the host free for the next request", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { createThumbHost } = await import("../src/session/thumb-host.ts");
    const sent = [];
    let kills = 0;
    const host = createThumbHost({
        timeoutMs: 30,
        send: (req, transfer) => new Promise((resolve) => { sent.push({ req, transfer, resolve }); }),
        kill: () => { kills++; },
    });
    const req = () => ({ bytes: new ArrayBuffer(4), width: 1, height: 1 });
    const first = host.draw(req());
    await until(() => sent.length === 1, "the first draw to reach the worker");
    assert.equal(host.busy, true, "the host is busy while the worker is drawing");
    const timedOut = await first;
    assert.deepEqual(timedOut, { refused: "timeout" });
    assert.equal(kills, 1, "the worker was killed exactly once");
    assert.equal(host.busy, false, "the host is free after the timeout");
    assert.equal(host.waiting, 0);
    // The next request reaches a fresh worker.
    const second = host.draw(req());
    await until(() => sent.length === 2, "the next draw to reach a fresh worker");
    assert.equal(host.busy, true);
    sent[1].resolve({ thumb: DRAWN });
    const drawn = await second;
    assert.deepEqual(drawn, DRAWN);
    assert.equal(kills, 1, "no kill on a draw that answered in time");
    // A late answer from the dead worker's request changes nothing.
    sent[0].resolve({ thumb: { image: WEBP_OK, width: 9, height: 9 } });
    await new Promise((r) => setTimeout(r, 5));
    assert.equal(host.busy, false);
    assert.equal(kills, 1);

    // Through the server: a timeout is `failed` with the too-long sentence, the channel is disposed, and the next
    // request on a fresh worker is answered.
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "plot.png", content: png(2, 2) }] } });
    let sends = 0, kills2 = 0;
    let release;
    const h2 = createThumbHost({
        timeoutMs: 25,
        send: () => {
            sends++;
            if (sends === 1) return new Promise(() => {});
            release = () => {};
            return Promise.resolve({ thumb: DRAWN });
        },
        kill: () => { kills2++; },
    });
    const srv = mod.filesThumbServer({ open: fx.open, draw: (req) => h2.draw(req) });
    const a = await srv.thumbnail("s1", "attached/h1/plot.png");
    assert.deepEqual(a, { fail: "failed", message: SENTENCE.tooLong });
    assert.equal(kills2, 1);
    assert.equal(fx.stats.disposed, fx.stats.opened, "the channel was disposed after the timeout");
    const b = await srv.thumbnail("s1", "attached/h1/plot.png");
    assert.ok(b.ok, JSON.stringify(b));
    assert.equal(sends, 2, "the retry asked the fresh worker");
    assert.equal(fx.stats.disposed, fx.stats.opened);
    assert.equal(typeof release, "function");
});

// --- row 15: a file past the byte bound is refused on its stat, before the blob is opened ---

test("RED TEAM (thumbnail server): a file over the 20 MiB bound is refused on its stat with the spec's sentence, and its blob is never asked", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    assert.equal(mod.THUMB_SOURCE_MAX, 20 * 1024 * 1024, "the byte bound is the spec's 20 MiB");
    const BIG = mod.THUMB_SOURCE_MAX + 2 ** 20;
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "big.png", size: BIG },
                { handle: "h2", name: "small.png", content: png(2, 2) },
            ],
        },
    });
    const { thumbnail } = serve(mod, fx);
    const r = await thumbnail("s1", "attached/h1/big.png");
    assert.deepEqual(r, { fail: "invalid", message: tooLargeBytes(BIG, mod.THUMB_SOURCE_MAX) });
    assert.equal(r.message, "too large to preview: 21.0 MB; previews are read up to 20 MB");
    assert.equal(fx.stats.open, 0, "the file was never opened");
    assert.equal(fx.stats.read, 0, "not a byte was read");
    assert.equal(fx.stats.blob, 0, "the blob was never asked for");
    assert.equal(fx.stats.draw, 0, "nothing was drawn");
    assert.equal(fx.stats.disposed, fx.stats.opened);
    // Positive control: the small file in the same world is drawn.
    const good = await thumbnail("s1", "attached/h2/small.png");
    assert.ok(good.ok, JSON.stringify(good));
    assert.equal(fx.stats.blob, 1);
});

// --- row 16: an animated GIF is one decode and one frame, and the answer is the capped picture ---

test("RED TEAM (thumbnail): an animated GIF of 10,000 frames is decoded once and answered as one capped picture", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { createThumbHost } = await import("../src/session/thumb-host.ts");
    const { drawThumb } = await import("../src/session/thumb-draw.ts");
    const frames = 10_000;
    const gifBytes = animatedGif(frames);
    assert.ok(gifBytes.length < mod.THUMB_HEAD_BYTES, "the fixture is one head: this row is about frames, not the tail read");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "anim.gif", content: gifBytes }] } });
    const seen = { decodes: 0, closes: 0, drawImages: 0, qualities: [], blobSize: 0, resize: null, resizeQuality: null };
    const realm = {
        decode: async (blob, opts) => {
            seen.decodes++; seen.blobSize = blob.size;
            seen.resize = [opts.resizeWidth, opts.resizeHeight];
            seen.resizeQuality = opts.resizeQuality;
            return { width: 2, height: 2, close: () => { seen.closes++; } };
        },
        canvas: (w, h) => ({
            getContext: () => ({ drawImage: () => { seen.drawImages++; } }),
            convertToBlob: async ({ type, quality }) => { seen.qualities.push(quality); return new Blob([new Uint8Array([1, 2, 3])], { type }); },
        }),
    };
    const reqs = [];
    const host = createThumbHost({
        send: async (req) => { reqs.push(req); return { thumb: await drawThumb(req.thumb, realm) }; },
        kill: () => {},
    });
    const srv = mod.filesThumbServer({ open: fx.open, draw: (req) => host.draw(req) });
    const r = await srv.thumbnail("s1", "attached/h1/anim.gif");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(reqs.length, 1, "one request reached the worker");
    assert.equal(reqs[0].thumb.bytes.byteLength, gifBytes.length, "the worker got the whole file");
    assert.equal(seen.decodes, 1, "10,000 frames are still one decode");
    assert.equal(seen.drawImages, 1, "and one draw of the first frame");
    assert.equal(seen.closes, 1, "the bitmap is closed");
    assert.equal(seen.blobSize, gifBytes.length);
    assert.deepEqual(seen.resize, [2, 2], "a 2x2 image is not enlarged");
    assert.equal(seen.resizeQuality, "medium");
    assert.deepEqual(seen.qualities, [mod.THUMB_QUALITIES[0]], "the first quality fit: the loop stopped there");
    assert.deepEqual(r.ok.source, { width: 2, height: 2, format: "gif" });
    assert.deepEqual([r.ok.width, r.ok.height], [2, 2]);
    assert.ok(r.ok.width <= mod.THUMB_SIDE && r.ok.height <= mod.THUMB_SIDE);
    const decoded = Buffer.from(r.ok.image.slice("data:image/webp;base64,".length), "base64");
    assert.ok(decoded.length > 0 && decoded.length <= mod.THUMB_MAX_BYTES);
    assert.equal(fx.stats.disposed, fx.stats.opened);
});

// --- row 22: a flood past the queue answers busy at once, leaves files.list and the Python mount answerable, and disposes every channel ---

test("RED TEAM (thumbnail): a flood past the queue answers busy at once, the reader stays answerable to files.list and the mount, and no channel leaks", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const { createThumbHost } = await import("../src/session/thumb-host.ts");
    const plot = png(8, 8);
    const fx = fixture({
        attached: {
            s1: [
                { handle: "h1", name: "plot.png", content: plot },
                { handle: "h2", name: "hidden.png", content: png(2, 2) },
            ],
        },
        hidden: (s, p) => p === "attached/h2/hidden.png",
    });
    let openGate;
    const gate = new Promise((r) => { openGate = r; });
    const sends = [];
    let kills = 0;
    const host = createThumbHost({
        send: async (req) => { sends.push(req); await gate; return { thumb: DRAWN }; },
        kill: () => { kills++; },
    });
    let draws = 0;
    const srv = mod.filesThumbServer({ open: fx.open, draw: (req) => { draws++; return host.draw(req); } });
    const total = 1 + mod.THUMB_QUEUE_MAX + 2;
    // One draw in flight first, so the queue count is what waits behind it and the over-queue count is exact.
    const first = srv.thumbnail("s1", "attached/h1/plot.png");
    await until(() => sends.length === 1 && host.waiting === 0 && draws === 1, "the first draw to be in flight");
    const rest = Array.from({ length: total - 1 }, () => srv.thumbnail("s1", "attached/h1/plot.png"));
    await until(() => draws === 1 + mod.THUMB_QUEUE_MAX && host.waiting === mod.THUMB_QUEUE_MAX && sends.length === 1, "the flood to fill the queue");

    // While the worker is blocked, the other reader clients are not: files.list answers within 500 ms...
    const listSrv = filesListServer({ open: () => fx.reader.openChannel("files", { formsOnce: true }), attachedCount: async () => 2 });
    const listed = await within(500, listSrv.list("s1", "attached/h1"), "files.list during the thumbnail flood");
    assert.ok(listed.ok, JSON.stringify(listed));
    assert.ok(listed.ok.entries.some((e) => e.name === "plot.png" && e.kind === "file"), "files.list listed the same file");
    // ...and the Python mount's own reader channel stats, opens and reads the first bytes within 500 ms.
    const mount = await within(500, (async () => {
        const ch = fx.reader.openChannel("files");
        ch.setSession("s1");
        const st = await ch.stat("attached/h1/plot.png");
        const { fd, size } = await ch.open("attached/h1/plot.png");
        const dest = new Uint8Array(8);
        const n = await ch.read(fd, 0, 8, dest);
        await ch.close(fd);
        ch.dispose();
        return { st, size, n, dest };
    })(), "the Python mount's reader during the thumbnail flood");
    assert.equal(mount.st.size, plot.length);
    assert.equal(mount.n, 8);
    assert.deepEqual([...mount.dest], PNG_SIG);

    // Release the worker: the one in flight and the queued ones draw; the two over the queue were answered busy at once.
    openGate();
    const results = await Promise.all([first, ...rest]);
    const busy = results.filter((r) => !r.ok && r.message === SENTENCE.busy);
    const oks = results.filter((r) => r.ok);
    assert.equal(busy.length, 2, JSON.stringify(results.map((r) => (r.ok ? "ok" : r.message))));
    assert.equal(oks.length, 1 + mod.THUMB_QUEUE_MAX);
    for (const r of busy) assert.deepEqual(r, { fail: "unavailable", message: SENTENCE.busy });
    for (const r of oks) assert.equal(r.ok.image, WEBP_OK);
    assert.equal(sends.length, 1 + mod.THUMB_QUEUE_MAX, "the over-queue requests never reached the worker");
    assert.equal(fx.stats.opened, 1 + mod.THUMB_QUEUE_MAX, "the over-queue requests opened no channel");
    assert.equal(kills, 0, "no draw was killed");
    assert.equal(host.waiting, 0);
    assert.equal(host.busy, false);
    assert.equal(fx.stats.disposed, fx.stats.opened, "every flood request disposed its channel");

    // Hidden, missing and a throwing draw each dispose the channel they opened too.
    const before = fx.stats.opened;
    const failing = mod.filesThumbServer({ open: fx.open, draw: async () => { throw new Error("the drawing broke"); } });
    const refused = await Promise.all([
        failing.thumbnail("s1", "attached/h2/hidden.png"),
        failing.thumbnail("s1", "attached/h1/missing.png"),
        failing.thumbnail("s1", "attached/h1/plot.png"),
    ]);
    assert.deepEqual(refused.map((r) => r.fail), ["forbidden", "not-found", "failed"]);
    assert.equal(fx.stats.opened - before, 3);
    assert.equal(fx.stats.disposed, fx.stats.opened, "every refused or failed request disposed its channel");
});

// --- row 23: the pixel bound is inclusive, read from the constant, on a generated header rather than a 40 MP body ---

test("RED TEAM (thumbnail server): a header claiming exactly the pixel bound is drawn and one megapixel over is refused, from the constant", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const P = mod.THUMB_PIXELS_MAX;
    // A whole factor pair of the bound: the largest divisor at or under its square root.
    let w = Math.floor(Math.sqrt(P));
    while (w > 1 && P % w !== 0) w--;
    const h = P / w;
    assert.equal(w * h, P, "the pair is exactly the bound");
    const atBound = png(w, h);
    assert.ok(atBound.length < 1024, "a header, not a megapixel body");
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "at.png", content: atBound }] } });
    const scale = Math.min(1, mod.THUMB_SIDE / Math.max(w, h));
    const fitW = Math.max(1, Math.min(mod.THUMB_SIDE, Math.round(w * scale)));
    const fitH = Math.max(1, Math.min(mod.THUMB_SIDE, Math.round(h * scale)));
    const srv = mod.filesThumbServer({
        open: fx.open,
        draw: async (req) => { fx.stats.draw++; fx.stats.drawReqs.push(req); return { image: WEBP_OK, width: req.width, height: req.height }; },
    });
    const r = await srv.thumbnail("s1", "attached/h1/at.png");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(fx.stats.draw, 1, "the file exactly at the bound is drawn");
    assert.deepEqual([fx.stats.drawReqs[0].width, fx.stats.drawReqs[0].height], [fitW, fitH], "drawn at the fitted side");
    assert.ok(Math.max(fx.stats.drawReqs[0].width, fx.stats.drawReqs[0].height) <= mod.THUMB_SIDE);
    assert.deepEqual(r.ok.source, { width: w, height: h, format: "png" });
    assert.deepEqual([r.ok.width, r.ok.height], [fitW, fitH]);
    assert.equal(fx.stats.disposed, fx.stats.opened);

    // One pixel over the bound: refused, its message computed from the same constant, no draw.
    const over = P + 1;
    const overFile = png(over, 1);
    assert.ok(overFile.length < 1024, "a header, not a megapixel body");
    const fx2 = fixture({ attached: { s1: [{ handle: "h1", name: "over.png", content: overFile }] } });
    const { thumbnail, } = serve(mod, fx2);
    const refused = await thumbnail("s1", "attached/h1/over.png");
    assert.deepEqual(refused, { fail: "invalid", message: tooLargePixels(over, P) });
    assert.equal(fx2.stats.draw, 0, "nothing over the bound is drawn");
    assert.deepEqual(sortedKeys(refused), ["fail", "message"], "the refusal has no file name or path");
    assert.equal(JSON.stringify(refused).includes("over.png"), false);
    assert.equal(fx2.stats.disposed, fx2.stats.opened);
});

// --- row 24: the bytes handed to the drawing are the whole file, header and body, past the head read ---

test("RED TEAM (thumbnail server): the bytes handed to the drawing are the file's own bytes for a file larger than the head: head intact, body intact, length equals size", { ...T, todo: TODO }, async () => {
    const mod = await import("../src/session/files-thumb-serve.ts");
    const total = mod.THUMB_HEAD_BYTES + 4096;
    const file = new Uint8Array(total);
    for (let i = 0; i < total; i++) file[i] = (i * 31 + 7) & 255;
    file.set(png(8, 8), 0);
    assert.ok(file.length > mod.THUMB_HEAD_BYTES);
    const fx = fixture({ attached: { s1: [{ handle: "h1", name: "large.png", content: file }] } });
    const { thumbnail } = serve(mod, fx);
    const r = await thumbnail("s1", "attached/h1/large.png");
    assert.ok(r.ok, JSON.stringify(r));
    assert.equal(fx.stats.draw, 1);
    const req = fx.stats.drawReqs[0];
    const got = new Uint8Array(req.bytes);
    assert.equal(got.byteLength, total, "the drawing got the whole file's length");
    assert.deepEqual(got.subarray(0, 128), file.subarray(0, 128), "the head the header was read from reached the drawing intact");
    assert.deepEqual(got.subarray(mod.THUMB_HEAD_BYTES - 64, mod.THUMB_HEAD_BYTES + 64), file.subarray(mod.THUMB_HEAD_BYTES - 64, mod.THUMB_HEAD_BYTES + 64), "the bytes across the head boundary are the file's");
    assert.deepEqual(got.subarray(total - 64), file.subarray(total - 64), "the tail is the file's, not zeros");
    assert.deepEqual([req.width, req.height], [mod.THUMB_SIDE, mod.THUMB_SIDE].map((s) => Math.min(s, 8)));
    assert.deepEqual(r.ok.source, { width: 8, height: 8, format: "png" });
    assert.equal(fx.stats.disposed, fx.stats.opened);
});

// --- Shane's privacy ruling: a thumbnail's bytes never enter a run's context, a tool result, or an export a model reads ---

test("RED TEAM (thumbnail): a thumbnail's bytes never enter a run's context, a tool result, or an export a model reads", { ...T, todo: TODO }, async () => {
    const { FS_READ_OPS, FS_WRITE_OPS } = await import("../src/ml/ml-fs.ts");
    const { builtinTools } = await import("../src/tools/tool-registry.ts");
    const HASH_P = "beef0001";
    const MARKER = "THUMBNAIL-BYTES-7a1b9c";
    const markerB64 = Buffer.from(MARKER, "utf8").toString("base64");
    const IMAGE = `data:image/webp;base64,${markerB64}`;
    const ANSWER = { image: IMAGE, width: 1, height: 1, source: { width: 2, height: 2, format: "png" }, size: 7, mtimeMs: 1 };
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH_P, ts: 1, save: false, session: { hash: HASH_P, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const start = JSON.stringify([index.list(), index.backfill(HASH_P)]);
    const asked = [];
    const deps = new Proxy({
        runtime: "local", index, ownsRuntime: undefined,
        thumbnailFile: async (...a) => { asked.push(["thumbnailFile", ...a]); return { ok: ANSWER }; },
    }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return undefined; };
        },
    });
    const run = createCommandHandler(deps);
    const r = await run({ type: "files.thumbnail", session: { runtime: "local", hash: HASH_P }, path: "agent/plot.png" });
    assert.deepEqual(r, { ok: true, data: ANSWER }, "control: the answer itself carries the thumbnail's bytes");
    assert.ok(JSON.stringify(r).includes(markerB64), "control: the marker is the image's base64");
    // Only the thumbnail dep ran, with the session and path alone: nothing wrote the bytes to an event, a tool result or a store.
    assert.deepEqual(asked.map((a) => a[0]), ["thumbnailFile"], "no other dependency of the handler ran");
    assert.deepEqual(asked[0].slice(1), [HASH_P, "agent/plot.png"], "the server was given only the hash and the path");
    assert.equal(JSON.stringify(asked).includes(markerB64), false, "no recorded dependency call carries a thumbnail byte");
    // The run's events — what a run's context, a tool result and every export are built from — are unchanged and carry none of it.
    const end = JSON.stringify([index.list(), index.backfill(HASH_P)]);
    assert.equal(end, start, "the thumbnail changed no run state");
    assert.equal(end.includes(MARKER), false, "a run event carries the thumbnail marker");
    assert.equal(end.includes(markerB64), false, "a run event carries the thumbnail's base64");
    // And no ml.fs operation and no builtin agent tool draws or names a thumbnail: the model cannot ask for one.
    for (const op of [...FS_READ_OPS, ...FS_WRITE_OPS]) assert.equal(/thumb/i.test(op), false, `ml.fs op ${op}`);
    for (const tool of builtinTools()) {
        assert.equal(/thumb/i.test(tool.name), false, `builtin tool ${tool.name}`);
        for (const factory of tool.factories) assert.equal(/thumb/i.test(factory), false, `builtin tool ${tool.name} factory ${factory}`);
    }
});
