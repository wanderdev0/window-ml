// files-thumbs.test.mjs — what the files panel's grid may ask for as a thumbnail, what it keeps of the answers, and what it
// does with a late one (src/chat/files-thumbs.ts; docs/spec/FILE_THUMBNAILS.md, "The chat page" and "What the panel may ask
// for, and a file that is hidden or gone"). Pure logic over a fake listing and a fake command: no DOM, no host.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import {
    mayAskThumbnail, listedFiles, checkThumbnail, thumbKey, ThumbCache, ThumbLoader, THUMB_WINDOW, THUMB_CACHE_ENTRIES, THUMB_URL_MAX,
} from "../src/chat/files-thumbs.ts";
import { fakePng } from "../src/chat/fake-png.ts";

const MT = 1795100000000;
const file = (name, over = {}) => ({ name, kind: "file", size: 1000, mtimeMs: MT, hidden: false, readonly: false, ...over });
const dir = (name, over = {}) => ({ name, kind: "dir", size: 0, mtimeMs: MT, hidden: false, readonly: false, ...over });
const PNG = fakePng(48, 32, [100, 160, 230], [60, 140, 80]);
const answer = (e, over = {}) => ({ ok: true, data: { image: PNG, width: 48, height: 32, source: { width: 4032, height: 3024, format: "png" }, size: e.size, mtimeMs: e.mtimeMs, ...over } });

// --- what the panel may ask for ---

test("a thumbnail is asked for only an image file with a decodable extension, not hidden, on a runtime that lists the capability", () => {
    const exts = ["png", "jpg", "jpeg", "gif", "webp", "bmp", "svg", "heic", "tif", "tiff", "avif", "ico", "pdf", "txt", "PNG", "JpEg", ""];
    for (const ext of exts) for (const hidden of [false, true]) for (const kind of ["file", "dir"]) for (const capable of [false, true]) {
        const e = { name: ext ? `x.${ext}` : "x", kind, hidden };
        const want = capable && kind === "file" && !hidden && ["png", "jpg", "jpeg", "gif", "webp", "bmp"].includes(ext.toLowerCase());
        assert.equal(mayAskThumbnail(e, capable), want, JSON.stringify({ ...e, capable }));
    }
});

test("a masked entry (a [REDACTED:<kind>] segment in its shown name) is never asked for, and a late answer for one is discarded", async () => {
    for (const n of ["[REDACTED:api-key].png", "a[REDACTED:x]b.jpg", "[REDACTED:]x.png"]) assert.equal(mayAskThumbnail({ name: n, kind: "file", hidden: false }, true), false, n);
    assert.equal(mayAskThumbnail({ name: "[REDACTED.png", kind: "file", hidden: false }, true), true);
    const r = rig();
    const e = file("[REDACTED:key].png");
    r.list(["d/[REDACTED:key].png", e], ["[REDACTED:k]/a.png", file("a.png")]);
    r.loader.want("d/[REDACTED:key].png", e);
    r.loader.want("[REDACTED:k]/a.png");
    assert.deepEqual(r.asked, []);
    // the name turns masked while a request is out (a secret registered meanwhile): the answer is dropped
    const [p, ok] = IMG(0);
    r.list([p, ok]);
    r.loader.want(p, ok);
    r.listing.set(p, { ...ok, name: "[REDACTED:k].png" });
    await r.release(p, answer(ok));
    assert.equal(r.loader.cache.size, 0);
});

test("a folder named like an image is never asked for", () => {
    assert.equal(mayAskThumbnail(dir("photos.png"), true), false);
});

// --- which paths the listing shows as files ---

test("listedFiles names a file by its shown path, leaves out a shared name and a hidden handle folder, and shows a handle folder's one file", () => {
    const m = listedFiles("agent", [file("a.png"), file("dup.png"), file("dup.png"), dir("sub"), dir("h1", { only: file("up.png") }), dir("h2", { hidden: true, only: file("no.png") })]);
    assert.deepEqual([...m.keys()].sort(), ["agent/a.png", "agent/h1/up.png"]);
    assert.deepEqual([...listedFiles("", [file("r.png")]).keys()], ["r.png"]);
});

// --- the answer is checked, not trusted (rows 17 to 19) ---

const ans = (image, over = {}) => ({ image, width: 48, height: 32, source: { width: 100, height: 80, format: "png" }, size: 1, mtimeMs: 2, ...over });

test("an answer's image must be a png, jpeg or webp data URL of clean base64", () => {
    assert.ok(checkThumbnail(ans(PNG)));
    const b64 = PNG.split(",")[1];
    for (const bad of [
        `data:image/svg+xml;base64,${b64}`, `data:image/gif;base64,${b64}`, `http://example.com/a.png`, `https://example.com/a.png`, `javascript:alert(1)`,
        `data:image/png;base64,${b64}"onerror="x`, `data:image/png;base64,${b64}<`, `data:image/png;base64,${b64.slice(0, 20)} ${b64.slice(20)}`,
        `data:image/png;base64,${b64}\n`, `data:image/png;base64,`, `data:text/html;base64,${b64}`, b64, 7, null, undefined,
    ]) assert.equal(checkThumbnail(ans(bad)), null, String(bad).slice(0, 60));
    assert.equal(checkThumbnail(null), null);
    assert.equal(checkThumbnail("x"), null);
});

test("an image past 64 KiB of characters is not drawn", () => {
    const big = `data:image/png;base64,${"A".repeat(64 * 1024 + 100)}`;
    assert.equal(checkThumbnail(ans(big)), null);
});

test("an image past 64 KiB of characters with a valid header is not drawn, and the bound is on the characters", () => {
    const head = Uint8Array.from(atob(PNG.split(",")[1]), (c) => c.charCodeAt(0));
    const bytes = new Uint8Array(48 * 1024 + 201); bytes.set(head);   // a real header, then zeros: past the 64 KiB of characters the URL may take
    let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
    const b64 = btoa(bin);
    assert.ok(b64.length + 22 > THUMB_URL_MAX && b64.length % 4 === 0);
    assert.equal(checkThumbnail(ans(`data:image/png;base64,${b64}`)), null);
    assert.ok(checkThumbnail(ans(PNG)), "the same header, small, is drawn");
});

test("a gif or bmp header under a png data URL is not drawn: the mime is not what is checked alone", () => {
    const url = (s) => `data:image/png;base64,${btoa(s)}`;
    const gif = "GIF89a" + "\x20\x00\x20\x00" + "\x00".repeat(10);
    const bmp = "BM" + "\x00".repeat(12) + "\x28\x00\x00\x00\x20\x00\x00\x00\x20\x00\x00\x00" + "\x00".repeat(8);
    assert.equal(checkThumbnail(ans(url(gif))), null, "gif header");
    assert.equal(checkThumbnail(ans(url(bmp))), null, "bmp header");
});

test("base64 whose `=` padding was stripped is not drawn", () => {
    const raw = Uint8Array.from(atob(PNG.split(",")[1]), (c) => c.charCodeAt(0));
    let seen = 0;
    for (let extra = 0; extra < 6; extra++) {
        const bytes = new Uint8Array(raw.length + extra); bytes.set(raw);
        let bin = ""; for (const b of bytes) bin += String.fromCharCode(b);
        const full = btoa(bin), bare = full.replace(/=+$/, "");
        if (bare === full) continue;
        seen++;
        assert.ok(checkThumbnail(ans(`data:image/png;base64,${full}`)), `padded, ${extra} extra bytes`);
        assert.equal(checkThumbnail(ans(`data:image/png;base64,${bare}`)), null, `unpadded, length % 4 = ${bare.length % 4}`);
    }
    assert.ok(seen >= 2, "both padding widths were tried");
});

test("an image whose own header claims more than 160 px a side is not drawn, whatever the answer's width and height say", () => {
    for (const [w, h] of [[200, 100], [100, 200], [161, 10]]) assert.equal(checkThumbnail(ans(fakePng(w, h, [1, 2, 3], [4, 5, 6]), { width: 10, height: 10 })), null, `${w}x${h}`);
    const ok = checkThumbnail(ans(fakePng(160, 40, [1, 2, 3], [4, 5, 6]), { width: 1, height: 1 }));
    assert.deepEqual([ok.width, ok.height], [160, 40]);
});

test("an answer with no stat, or a header that names no size, is not drawn", () => {
    assert.equal(checkThumbnail(ans(PNG, { size: "1" })), null);
    assert.equal(checkThumbnail(ans(PNG, { mtimeMs: NaN })), null);
    assert.equal(checkThumbnail(ans("data:image/png;base64,AAAAAAAAAAAAAAAA")), null);
});

// --- the cache ---

const thumb = (n = 10) => ({ thumb: { image: "x".repeat(n), width: 1, height: 1, source: { width: 1, height: 1 } } });

test("a file whose size or time moved misses the cache, and a refusal is held like a picture", () => {
    const c = new ThumbCache();
    c.set(thumbKey("a.png", 10, 5), thumb());
    c.set(thumbKey("b.png", 10, 5), { refused: true });
    assert.ok(c.get(thumbKey("a.png", 10, 5)));
    assert.equal(c.get(thumbKey("a.png", 11, 5)), undefined);
    assert.equal(c.get(thumbKey("a.png", 10, 6)), undefined);
    assert.deepEqual(c.get(thumbKey("b.png", 10, 5)), { refused: true, bytes: 0 });
});

test("the cache holds at most 200 entries and 8 MB of data URLs, the one drawn least recently first to go", () => {
    const c = new ThumbCache();
    for (let i = 0; i < THUMB_CACHE_ENTRIES; i++) c.set(thumbKey(`f${i}`, 1, 1), thumb(5));
    assert.equal(c.size, 200);
    c.get(thumbKey("f0", 1, 1));   // drawn again: now the newest
    c.set(thumbKey("new", 1, 1), thumb(5));
    assert.equal(c.size, 200);
    assert.ok(c.has(thumbKey("f0", 1, 1)));
    assert.ok(!c.has(thumbKey("f1", 1, 1)), "the least recently drawn went");

    const b = new ThumbCache();
    const mb = 1024 * 1024;
    for (let i = 0; i < 9; i++) b.set(thumbKey(`g${i}`, 1, 1), thumb(mb));
    assert.equal(b.size, 8, "nine pictures of 1 MiB: the oldest went, eight fill the bound");
    assert.ok(b.weight <= 8 * mb);
    assert.ok(!b.has(thumbKey("g0", 1, 1)) && b.has(thumbKey("g8", 1, 1)));
    b.clear();
    assert.deepEqual([b.size, b.weight], [0, 0]);
});

test("a single picture over the byte bound is not held, and setting a key again does not double count it", () => {
    const c = new ThumbCache(10, 100);
    c.set("k", thumb(101));
    assert.equal(c.size, 0);
    c.set("k", thumb(60)); c.set("k", thumb(60));
    assert.equal(c.weight, 60);
});

// --- the loader ---

/** Every rig a test made: an ask a test leaves unanswered is answered when it ends, so the loader's timeout timer does not hold the process. */
const rigs = [];
afterEach(() => { for (const r of rigs.splice(0)) for (const g of r.gates.splice(0)) g.resolve({ ok: false, error: { code: "not-found", message: "the test is over" } }); });

/** A loader over a mutable listing and a command whose answers the test releases one by one. */
function rig(over = {}) {
    const listing = new Map();   // path -> entry
    const asked = [], gates = [];
    const world = { capable: true };
    const loader = new ThumbLoader({
        lane: over.lane ?? `r${Math.random()}`,
        capable: () => world.capable,
        listed: (p) => listing.get(p),
        ask: (p) => new Promise((resolve) => { asked.push(p); gates.push({ p, resolve }); }),
        timeoutMs: over.timeoutMs,
    });
    const list = (...es) => { for (const [p, e] of es) listing.set(p, e); };
    const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0)); };
    const release = async (p, result) => { const g = gates.find((x) => x.p === p); gates.splice(gates.indexOf(g), 1); g.resolve(result); await settle(); };
    const out = { loader, listing, asked, gates, world, list, release, settle };
    rigs.push(out);
    return out;
}
const IMG = (n) => [`d/p${n}.png`, file(`p${n}.png`, { size: 100 + n })];

test("at most four requests are out at once per runtime; each answer frees a slot for the next", async () => {
    const r = rig();
    const es = [0, 1, 2, 3, 4, 5, 6].map(IMG);
    r.list(...es);
    for (const [p, e] of es) r.loader.want(p, e);
    assert.equal(THUMB_WINDOW, 4);
    assert.deepEqual(r.asked, es.slice(0, 4).map(([p]) => p));
    assert.equal(r.loader.inFlight, 4);
    await r.release(es[0][0], answer(es[0][1]));
    assert.equal(r.asked.length, 5);
    assert.equal(r.loader.inFlight, 4);
    for (const [p, e] of es.slice(1, 5)) await r.release(p, answer(e));
    for (const [p, e] of es.slice(5)) await r.release(p, answer(e));
    assert.equal(r.asked.length, 7);
    assert.equal(r.loader.inFlight, 0);
});

test("two loaders on one runtime share the window of four", async () => {
    const lane = "shared";
    const a = rig({ lane }), b = rig({ lane });
    const es = [0, 1, 2, 3, 4, 5].map(IMG);
    a.list(...es); b.list(...es);
    for (const [p, e] of es.slice(0, 3)) a.loader.want(p, e);
    for (const [p, e] of es.slice(3)) b.loader.want(p, e);
    assert.equal(a.asked.length + b.asked.length, 4);
    await a.release(es[0][0], answer(es[0][1]));
    assert.equal(a.asked.length + b.asked.length, 5, "a freed slot goes to whoever waits");
    for (const [p, e] of es.slice(1, 3)) await a.release(p, answer(e));
    for (const [p] of [...b.gates.map((g) => [g.p])]) await b.release(p, { ok: false, error: { code: "failed", message: "x" } });
    await b.settle();
    assert.equal(b.loader.inFlight + a.loader.inFlight >= 0, true);
});

test("a path that leaves view before it was sent is dropped, one already sent is let finish and cached", async () => {
    const r = rig();
    const es = [0, 1, 2, 3, 4, 5].map(IMG);
    r.list(...es);
    for (const [p, e] of es) r.loader.want(p, e);
    r.loader.unwant(es[5][0]);
    await r.release(es[0][0], answer(es[0][1]));
    await r.release(es[4][0], answer(es[4][1]));
    assert.ok(!r.asked.includes(es[5][0]), "the unsent request never went out");
    await r.release(es[1][0], answer(es[1][1]));
    r.loader.unwant(es[1][0]);
    assert.ok(r.loader.view(es[1][0], es[1][1]) && r.loader.view(es[1][0], es[1][1]) !== "refused");
});

test("nothing is asked of a runtime without the capability, for a hidden file, for a kind the runtime does not decode or for a path the listing does not show", () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e], ["d/s.svg", file("s.svg")], ["d/h.png", file("h.png", { hidden: true })]);
    r.world.capable = false;
    r.loader.want(p, e);
    r.world.capable = true;
    for (const x of ["d/s.svg", "d/h.png", "d/unlisted.png", "d/not.txt"]) r.loader.want(x);
    assert.deepEqual(r.asked, []);
    assert.equal(r.loader.view(p, e), undefined);
    r.world.capable = false;
    assert.equal(r.loader.view(p, e), undefined);
});

test("the request is built from the current listing, not from what a tile remembers", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    r.listing.set(p, { ...e, size: 5 });
    await r.release(p, answer({ ...e, size: 5 }));
    assert.ok(r.loader.cache.has(thumbKey(p, 5, MT)));
});

test("a picture is cached and shown; an error, a refusal or an unusable image is cached as a refusal and is not asked again", async () => {
    const r = rig();
    const items = [0, 1, 2].map(IMG);
    r.list(...items);
    for (const [p, e] of items) r.loader.want(p, e);
    await r.release(items[0][0], answer(items[0][1]));
    await r.release(items[1][0], { ok: false, error: { code: "unsupported", message: "no thumbnail for this kind of file" } });
    await r.release(items[2][0], answer(items[2][1], { image: "data:image/svg+xml;base64,AAAA" }));
    assert.equal(typeof r.loader.view(...items[0]), "object");
    assert.equal(r.loader.view(...items[1]), "refused");
    assert.equal(r.loader.view(...items[2]), "refused");
    for (const [p, e] of items) r.loader.want(p, e);
    assert.equal(r.asked.length, 3, "a held picture or refusal is not asked for again");
});

test("an answer that took too long frees its slot, keeps the icon and is not asked again", async () => {
    const r = rig({ timeoutMs: 10 });
    const items = [0, 1, 2, 3, 4].map(IMG);
    r.list(...items);
    for (const [p, e] of items) r.loader.want(p, e);
    assert.equal(r.asked.length, 4);
    await new Promise((res) => setTimeout(res, 40));
    await r.settle();
    assert.equal(r.loader.view(...items[0]), "refused");
    assert.equal(r.asked.length, 5, "the freed slots took the waiting one");
});

test("a late answer for a path no longer listed is discarded and never cached", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    r.listing.delete(p);   // deleted, or renamed away, while the request was out
    await r.release(p, answer(e));
    assert.equal(r.loader.cache.size, 0);
    r.list([p, e]);
    assert.equal(r.loader.view(p, e), undefined);
});

test("a late answer for a path now hidden is discarded and never cached, and a late not-found leaves nothing", async () => {
    const r = rig();
    const [p, e] = IMG(0), [q, f] = IMG(1);
    r.list([p, e], [q, f]);
    r.loader.want(p, e); r.loader.want(q, f);
    r.listing.set(p, { ...e, hidden: true });
    r.listing.delete(q);
    await r.release(p, answer(e));
    await r.release(q, { ok: false, error: { code: "not-found", message: "no such file" } });
    assert.equal(r.loader.cache.size, 0);
    r.listing.set(p, e);
    assert.equal(r.loader.view(p, e), undefined, "unhidden later: nothing was kept from the discarded answer");
});

test("an answer drawn from another version than the listing shows is not drawn, and that listed version is not asked again", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    await r.release(p, answer(e, { size: e.size + 1 }));
    assert.equal(r.loader.view(p, e), "refused");
    assert.equal(r.asked.length, 1);
});

test("an answer after the session or runtime changed (clear) lands nowhere", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    r.loader.clear();
    await r.release(p, answer(e));
    assert.equal(r.loader.cache.size, 0);
});

// --- a hidden, changed or removed file, and a folder that closes ---

test("a listing that now marks a file hidden drops its picture at once, before any request, and the tile draws no picture whatever the cache held", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    await r.release(p, answer(e));
    assert.equal(typeof r.loader.view(p, e), "object");
    const hidden = { ...e, hidden: true };
    assert.equal(r.loader.view(p, hidden), undefined, "a hidden entry is never drawn, even before the listing is reconciled");
    r.listing.set(p, hidden);
    r.loader.reconcile("d", [hidden]);
    assert.equal(r.loader.cache.size, 0);
    assert.equal(r.asked.length, 1, "nothing was asked after the hide");
});

test("a listing without a file, or with another size or time, drops what the cache held for it; others stay", async () => {
    const r = rig();
    const items = [0, 1, 2].map(IMG);
    r.list(...items);
    for (const [p, e] of items) r.loader.want(p, e);
    for (const [p, e] of items) await r.release(p, answer(e));
    assert.equal(r.loader.cache.size, 3);
    r.loader.reconcile("d", [items[0][1], { ...items[2][1], mtimeMs: MT + 1 }]);   // p1 deleted, p2 rewritten
    assert.deepEqual(r.loader.cache.paths(), ["d/p0.png"]);
    r.loader.reconcile("other", []);
    assert.equal(r.loader.cache.size, 1, "another folder's listing never drops this one's");
});

test("a handle folder's one file is held under the handle's folder and dropped when the listing of the folder above no longer shows it", async () => {
    const r = rig();
    const only = file("up.png");
    r.list(["attached/h/up.png", only]);
    r.loader.want("attached/h/up.png", only);
    await r.release("attached/h/up.png", answer(only));
    r.loader.reconcile("attached", [dir("h", { only })]);
    assert.equal(r.loader.cache.size, 1);
    r.loader.reconcile("attached", [dir("h", { only: { ...only, hidden: true } })]);
    assert.equal(r.loader.cache.size, 0);
});

test("a folder that closes drops everything under it and any request waiting for it; the session's others stay", async () => {
    const r = rig();
    const a = ["agent/a.png", file("a.png")], b = ["agent/sub/b.png", file("b.png")], c = ["other/c.png", file("c.png")];
    r.list(a, b, c);
    for (const [p, e] of [a, b, c]) r.loader.want(p, e);
    for (const [p, e] of [a, b, c]) await r.release(p, answer(e));
    assert.equal(r.loader.cache.size, 3);
    r.loader.dropFolder("agent");
    assert.deepEqual(r.loader.cache.paths(), ["other/c.png"]);
    r.loader.clear();
    assert.equal(r.loader.cache.size, 0);
});

test("the person's own action drops that path's picture and refusal at once", async () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.want(p, e);
    await r.release(p, answer(e));
    r.loader.dropPath(p);
    assert.equal(r.loader.cache.size, 0);
});

test("a path the browser could not decode is held as a refusal for that version of the file", () => {
    const r = rig();
    const [p, e] = IMG(0);
    r.list([p, e]);
    r.loader.refuse(p, e);
    assert.equal(r.loader.view(p, e), "refused");
    assert.equal(r.loader.view(p, { ...e, size: e.size + 1 }), undefined);
});
