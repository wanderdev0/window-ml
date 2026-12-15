// thumb-image-workers.test.mjs — the offscreen document's real image-worker wiring (image-workers.ts) and the read cap of
// files.thumbnail (files-thumb-serve.ts): a thumbnail's timeout kills only the thumbnail worker, a compaction's crash
// answers only compactions in their `{ url: null, error }` shape, and a read that never settles frees its admission.

import { test } from "node:test";
import assert from "node:assert/strict";

import { createImageWorkers } from "../src/image-workers.ts";
import { filesThumbServer, THUMB_QUEUE_MAX, THUMB_READ_TIMEOUT_MS, THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";

/** Fake workers in the order the wiring starts them: every posted message recorded; `reply(i, data)`; `crash()`. */
function fakeWorkers() {
    const made = [];
    const start = () => {
        const w = {
            posted: [], terminated: 0, onmessage: null, onerror: null,
            postMessage(msg) { this.posted.push(msg); },
            terminate() { this.terminated++; },
            reply(i, data) { this.onmessage?.({ data: { id: this.posted[i].id, ...data } }); },
            crash(message) { this.onerror?.({ message }); },
        };
        made.push(w);
        return w;
    };
    return { made, start };
}
const tick = () => new Promise((r) => setImmediate(r));
/** `p`, or a named failure after `ms`: a row that would otherwise wait forever fails by name. */
const within = (p, ms, what) => Promise.race([p, new Promise((_, reject) => setTimeout(() => reject(new Error(`${what}: no answer in ${ms} ms`)), ms).unref())]);

// --- the two image workers as offscreen.ts builds them ---

test("image workers: a thumbnail's timeout kills only the thumbnail worker, and a compaction in flight completes with its own reply", async () => {
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start, { thumbTimeoutMs: 10 });
    const shot = iw.compact({ url: "data:image/png;base64,SHOT" });
    const thumb = iw.draw({ bytes: new ArrayBuffer(4), width: 1, height: 1 });
    await tick();
    assert.equal(f.made.length, 2, "each slot started its own worker");
    const compactW = f.made.find((w) => w.posted.some((m) => m.url));
    const thumbW = f.made.find((w) => w.posted.some((m) => m.thumb));
    assert.ok(compactW && thumbW && compactW !== thumbW, "the compaction and the thumbnail were posted to different workers");
    assert.deepEqual(await within(thumb, 2000, "thumbnail"), { refused: "timeout" });
    assert.equal(thumbW.terminated, 1, "the thumbnail worker is killed");
    assert.equal(compactW.terminated, 0, "the compaction worker is not");
    compactW.reply(0, { url: "data:image/webp;base64,SHOT" });
    assert.deepEqual(await within(shot, 2000, "compaction"), { url: "data:image/webp;base64,SHOT" });
    iw.stop("test end");
});

test("image workers: a compaction worker's crash answers the compaction { url: null, error } and leaves a thumbnail draw to its own worker", async () => {
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start, { thumbTimeoutMs: 60_000 });
    const shot = iw.compact({ url: "data:image/png;base64,SHOT" });
    const thumb = iw.draw({ bytes: new ArrayBuffer(4), width: 1, height: 1 });
    await tick();
    const compactW = f.made.find((w) => w.posted.some((m) => m.url));
    const thumbW = f.made.find((w) => w.posted.some((m) => m.thumb));
    compactW.crash("boom");
    assert.deepEqual(await within(shot, 2000, "compaction"), { url: null, error: "worker stopped: boom" });
    thumbW.reply(0, { thumb: { image: "data:image/webp;base64,AAAA", width: 1, height: 1 } });
    assert.deepEqual(await within(thumb, 2000, "thumbnail"), { image: "data:image/webp;base64,AAAA", width: 1, height: 1 });
    iw.stop("test end");
});

test("image workers: stopping both answers a pending compaction in its own { url: null, error } shape", async () => {
    const f = fakeWorkers();
    const iw = createImageWorkers(f.start);
    const shot = iw.compact({ url: "data:image/png;base64,SHOT" });
    iw.stop("closing");
    assert.deepEqual(await within(shot, 2000, "compaction"), { url: null, error: "closing" });
});

// --- the read cap: a stat, open or read that never settles ---

/** A channel whose `hang` step never settles; every open and dispose counted. */
function hangingChannel(hang, counts) {
    const data = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 3, 8, 6, 0, 0, 0]);
    const never = () => new Promise(() => {});
    return () => {
        counts.open++;
        return {
            setSession() {},
            stat: async () => hang === "stat" ? never() : { kind: "file", hidden: false, size: data.length, mtimeMs: 1 },
            open: async () => hang === "open" ? never() : { fd: 3, size: data.length },
            read: async (_fd, pos, len, dest) => { if (hang === "read") return never(); const part = data.subarray(pos, pos + len); dest.set(part); return part.length; },
            close: async () => { counts.close++; },
            dispose() { counts.dispose++; },
        };
    };
}

test("thumbnail server: the read cap is ten seconds", () => {
    assert.equal(THUMB_READ_TIMEOUT_MS, 10_000);
});

for (const hang of ["stat", "open", "read"]) {
    test(`thumbnail server: ${hang === "open" ? "an" : "a"} ${hang} that never settles is answered unavailable at the read cap, disposes its channel and frees its admission`, async () => {
        const counts = { open: 0, close: 0, dispose: 0 };
        const server = filesThumbServer({
            open: hangingChannel(hang, counts),
            draw: async (req) => ({ image: "data:image/webp;base64,AAAA", width: req.width, height: req.height }),
            readTimeoutMs: 20,
        });
        // more than the admission cap, all hung: without the cap every one would hold its slot forever
        const answers = await within(Promise.all(Array.from({ length: THUMB_QUEUE_MAX + 2 }, () => server.thumbnail("h", "agent/a.png"))), 3000, `hung ${hang}`);
        for (const a of answers) assert.ok(a.fail === "unavailable", `answered ${JSON.stringify(a)}`);
        assert.ok(answers.some((a) => a.message === THUMB_SENTENCE.unavailable), "an admitted request is answered at the cap");
        assert.equal(counts.dispose, counts.open, "every channel opened is disposed");
        if (hang === "read") assert.equal(counts.close, 0, "a channel past its cap is not waited on to close");
        // admission is free again: a working channel draws
        const ok = filesThumbServer({ open: hangingChannel("none", counts), draw: async (req) => ({ image: "data:image/webp;base64,AAAA", width: req.width, height: req.height }) });
        assert.ok((await ok.thumbnail("h", "agent/a.png")).ok);
        const after = await within(server.thumbnail("h", "agent/a.png"), 3000, "after the cap");
        assert.deepEqual(after, { fail: "unavailable", message: THUMB_SENTENCE.unavailable }, "the same server admits again: the request reaches the reader and hits the cap, not busy");
    });
}
