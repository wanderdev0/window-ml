// redteam-files-image-workers.test.mjs — RED TEAM for `files.image`'s draws in the offscreen document's image worker
// (docs/spec/REPLY_IMAGES.md, slice 1; rows 11 and 14 of the brief): a full picture queue never refuses a tile and a
// full tile queue never refuses a picture, the two queues take turns on the one worker, and a picture past its cap
// kills the worker and starts a fresh one. The requests reach the fake worker as they are posted; the reply echoes the
// request's own key so the row does not depend on the key's spelling beyond its being the one the request used.
import { test } from "node:test";
import assert from "node:assert/strict";

const { createImageWorkers } = await import("../src/image-workers.ts");

/** A clean drawn WebP data URL: magic RIFF....WEBP, VP8 chunk, two bytes each side. */
function webpUrl(w, h) {
    const b = new Uint8Array(30);
    b.set([0x52, 0x49, 0x46, 0x46], 0);           // RIFF
    b.set([0x16, 0, 0, 0], 4);
    b.set([0x57, 0x45, 0x42, 0x50], 8);           // WEBP
    b.set([0x56, 0x50, 0x38, 0x20], 12);          // "VP8 "
    b.set([0x0a, 0, 0, 0], 16);
    b.set([0x00, 0x00, 0x00, 0x9d, 0x01, 0x2a], 20); // key frame, start code
    b[26] = w & 0xff; b[27] = (w >> 8) & 0x7f;
    b[28] = h & 0xff; b[29] = (h >> 8) & 0x7f;
    return `data:image/webp;base64,${Buffer.from(b).toString("base64")}`;
}

const DRAWN = { image: webpUrl(2, 2), width: 2, height: 2 };
const imgReq = () => ({ bytes: new ArrayBuffer(4), width: 1, height: 1 });
const thumbReq = () => ({ bytes: new ArrayBuffer(4), width: 1, height: 1 });

/** Fake workers: every posted message recorded; `reply(i, value)` echoes the request's own key; `crash()`/`terminate()`. */
function fakeWorkers() {
    const made = [];
    const start = () => {
        const w = {
            posted: [], terminated: 0, onmessage: null, onerror: null,
            postMessage(msg) { this.posted.push(msg); },
            terminate() { this.terminated++; },
            reply(i, value) {
                const m = this.posted[i];
                const key = Object.keys(m).find((k) => k !== "id" && !["bytes", "width", "height"].includes(k));
                assert.ok(key, `a posted request names its kind: ${JSON.stringify(Object.keys(m))}`);
                this.onmessage?.({ data: { id: m.id, [key]: value } });
            },
            replyKey(i) {
                const m = this.posted[i];
                return Object.keys(m).find((k) => k !== "id" && !["bytes", "width", "height"].includes(k));
            },
            crash(message) { this.onerror?.({ message }); },
        };
        made.push(w);
        return w;
    };
    return { made, start };
}
const tick = () => new Promise((r) => setImmediate(r));
const realSetTimeout = globalThis.setTimeout;
const within = (p, ms, what) => Promise.race([p, new Promise((_, reject) => realSetTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms).unref())]);
/** Whether `p` has settled yet: a microtask flush, never a wait on a timer the row mocked. */
const settled = async (p) => {
    let done = false;
    p.then(() => { done = true; }, () => { done = true; });
    for (let k = 0; k < 8; k++) await tick();
    return done;
};
/** Wait (in microtasks) until the fake worker has posted at least `n` messages. */
const postedBy = async (w, n, what) => {
    for (let k = 0; k < 50; k++) { if (w.posted.length >= n) return; await tick(); }
    assert.fail(`${what}: only ${w.posted.length} of ${n} posted`);
};
const kind = (w, i) => w.replyKey(i);

// --- row 11: two queues of 16, one worker, taken in turn ---

test("RED TEAM (image workers, row 11): with the picture queue full a tile's ask is still accepted and taken next", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start);
    assert.equal(typeof iw.drawImage, "function", "the wiring offers drawImage beside draw");

    const first = iw.drawImage(imgReq());
    await tick();
    assert.equal(f.made.length, 1, "the picture and the tile share the one image worker");
    const w = f.made[0];
    await postedBy(w, 1, "the first picture");
    assert.notEqual(kind(w, 0), "thumb", "the first posted request is a picture, not a tile");

    // 16 pictures wait behind the one in flight; the 18th ask is busy.
    const queued = [];
    for (let i = 0; i < 16; i++) queued.push(iw.drawImage(imgReq()));
    assert.deepEqual(await within(iw.drawImage(imgReq()), 2000, "17th waiting picture"), { refused: "busy" });

    // The image queue is full, but the tile queue has its own places: a tile is accepted, not busy.
    const tile = iw.draw(thumbReq());
    assert.equal(await settled(tile), false, "the tile is accepted and waits its turn");
    assert.equal(await settled(first), false, "nothing is answered until the worker replies");
    assert.equal(w.posted.length, 1, "one draw at a time on the worker");

    // The first picture is answered: the tile goes next, ahead of the 16 waiting pictures.
    w.reply(0, DRAWN);
    assert.deepEqual(await within(first, 2000, "first picture"), DRAWN);
    await postedBy(w, 2, "the tile after the first picture");
    assert.equal(kind(w, 1), "thumb", "the tile is taken in its turn, not after all 16 pictures");

    w.reply(1, DRAWN);
    assert.deepEqual(await within(tile, 2000, "tile"), DRAWN);

    // Then the waiting pictures, in their order, each answered with DRAWN.
    for (let i = 0; i < 16; i++) {
        await postedBy(w, 3 + i, `picture ${i}`);
        assert.notEqual(kind(w, 2 + i), "thumb", `posted ${i} is a picture`);
        w.reply(2 + i, DRAWN);
        assert.deepEqual(await within(queued[i], 2000, `picture ${i}`), DRAWN);
    }
    assert.equal(f.made.length, 1, "no second worker was started for the pictures");
});

test("RED TEAM (image workers, row 11): with the tile queue full a picture's ask is still accepted and taken next", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start);
    const first = iw.draw(thumbReq());
    await tick();
    const w = f.made[0];
    await postedBy(w, 1, "the first tile");
    assert.equal(kind(w, 0), "thumb", "the first posted request is a tile");

    const queued = [];
    for (let i = 0; i < 16; i++) queued.push(iw.draw(thumbReq()));
    assert.deepEqual(await within(iw.draw(thumbReq()), 2000, "17th waiting tile"), { refused: "busy" });

    const img = iw.drawImage(imgReq());
    assert.equal(await settled(img), false, "the picture is accepted and waits its turn");
    assert.equal(w.posted.length, 1, "one draw at a time on the worker");

    w.reply(0, DRAWN);
    assert.deepEqual(await within(first, 2000, "first tile"), DRAWN);
    await postedBy(w, 2, "the picture after the first tile");
    assert.notEqual(kind(w, 1), "thumb", "the picture is taken in its turn, not after all 16 tiles");

    w.reply(1, DRAWN);
    assert.deepEqual(await within(img, 2000, "picture"), DRAWN);

    for (let i = 0; i < 16; i++) {
        await postedBy(w, 3 + i, `tile ${i}`);
        assert.equal(kind(w, 2 + i), "thumb", `posted ${i} is a tile`);
        w.reply(2 + i, DRAWN);
        assert.deepEqual(await within(queued[i], 2000, `tile ${i}`), DRAWN);
    }
    assert.equal(f.made.length, 1, "no second worker was started for the pictures");
});

test("RED TEAM (image workers, row 11): the two queues alternate while both wait, so neither starves the other", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start);
    const thumbs = [iw.draw(thumbReq()), iw.draw(thumbReq()), iw.draw(thumbReq())];
    const images = [iw.drawImage(imgReq()), iw.drawImage(imgReq()), iw.drawImage(imgReq())];
    await tick();
    const w = f.made[0];
    await postedBy(w, 1, "the first request");
    const order = [];
    for (let i = 0; i < 6; i++) {
        await postedBy(w, 1 + i, `request ${i}`);
        order.push(kind(w, i) === "thumb" ? "thumb" : "image");
        w.reply(i, DRAWN);
    }
    const answered = await within(Promise.all([...thumbs, ...images]), 2000, "all six");
    assert.deepEqual(answered.map((a) => a.image), Array(6).fill(DRAWN.image));
    for (let i = 0; i + 1 < order.length; i++) {
        assert.notEqual(order[i], order[i + 1], `taken in turn, back to back: ${order.join(",")}`);
    }
    assert.equal(order.filter((k) => k === "thumb").length, 3);
    assert.equal(order.filter((k) => k === "image").length, 3);
});

// --- row 14: the cap kills the worker, and the next ask starts a fresh one ---

test("RED TEAM (image workers, row 14): a picture past its cap is answered timeout, the worker is killed, and the next picture starts a fresh one", async (t) => {
    t.mock.timers.enable({ apis: ["setTimeout"] });
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start);
    const first = iw.drawImage(imgReq());
    await tick();
    assert.equal(f.made.length, 1);
    const w1 = f.made[0];
    await postedBy(w1, 1, "the first picture");
    t.mock.timers.tick(60_000);
    assert.deepEqual(await within(first, 2000, "timed-out picture"), { refused: "timeout" });
    assert.equal(w1.terminated, 1, "the worker was killed at the cap");

    const second = iw.drawImage(imgReq());
    await tick();
    assert.equal(f.made.length, 2, "the next picture starts a fresh worker");
    const w2 = f.made[1];
    await postedBy(w2, 1, "the second picture");
    assert.notEqual(w2, w1);
    w2.reply(0, DRAWN);
    assert.deepEqual(await within(second, 2000, "second picture"), DRAWN);
});
