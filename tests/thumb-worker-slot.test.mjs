// thumb-worker-slot.test.mjs — the offscreen document's dedicated workers (worker-slot.ts): replies matched by id, a stop or
// a crash failing only that slot's own pending requests with its stated reply, and the row the thumbnail slice owes
// screenshot compaction: a thumbnail's timeout kill never hangs, fails or feeds another job a compaction in flight.
import { test } from "node:test";
import assert from "node:assert/strict";

import { createWorkerSlot } from "../src/worker-slot.ts";
import { createThumbHost } from "../src/session/thumb-host.ts";

/** A fake worker: every posted message is recorded; `reply(i, data)` answers the i-th; `crash()` fires onerror. */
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
const COMPACT_FAILED = (why) => ({ url: null, error: why });
const THUMB_FAILED = (why) => ({ error: why });
const tick = () => new Promise((r) => setImmediate(r));

// --- one slot: ids, stop, crash, idle ---

test("worker slot: each request gets its own reply, matched by id, whatever order the worker answers in", async () => {
    const f = fakeWorkers();
    const slot = createWorkerSlot(f.start, 60_000, COMPACT_FAILED);
    const a = slot.request({ url: "a" }), b = slot.request({ url: "b" });
    const w = f.made[0];
    assert.equal(f.made.length, 1, "one worker for both");
    w.reply(1, { url: "B" });
    w.reply(0, { url: "A" });
    assert.deepEqual(await a, { url: "A" });
    assert.deepEqual(await b, { url: "B" });
    // a reply with an id nobody holds, or no id, is dropped
    w.onmessage({ data: { id: 999, url: "stray" } });
    w.onmessage({ data: { url: "no id" } });
    assert.equal(slot.pending, 0);
    slot.stop("test end");
});

test("worker slot: a request's own fields can never set its id", async () => {
    const f = fakeWorkers();
    const slot = createWorkerSlot(f.start, 60_000, COMPACT_FAILED);
    const a = slot.request({ url: "a" });
    const b = slot.request({ url: "b", id: 1 });
    const w = f.made[0];
    assert.notEqual(w.posted[1].id, w.posted[0].id);
    w.reply(0, { url: "A" });
    w.reply(1, { url: "B" });
    assert.deepEqual(await a, { url: "A" });
    assert.deepEqual(await b, { url: "B" });
    slot.stop("test end");
});

test("worker slot: stop fails every pending request with the stated reply, a late reply from the stopped worker is dropped, and the next request starts a fresh worker", async () => {
    const f = fakeWorkers();
    const slot = createWorkerSlot(f.start, 60_000, COMPACT_FAILED);
    const a = slot.request({ url: "a" });
    const old = f.made[0];
    slot.stop("stopped for the test");
    assert.deepEqual(await a, { url: null, error: "stopped for the test" });
    assert.equal(old.terminated, 1);
    const b = slot.request({ url: "b" });
    assert.equal(f.made.length, 2, "a fresh worker");
    old.onmessage?.({ data: { id: 2, url: "LATE" } });   // the old worker answering the new request's id
    f.made[1].reply(0, { url: "B" });
    assert.deepEqual(await b, { url: "B" }, "the new request gets the new worker's reply, never the stopped one's");
    slot.stop("test end");
});

test("worker slot: a crash fails every pending request with the stated reply and the next request starts a fresh worker", async () => {
    const f = fakeWorkers();
    const slot = createWorkerSlot(f.start, 60_000, COMPACT_FAILED);
    const a = slot.request({ url: "a" });
    f.made[0].crash("out of memory");
    assert.deepEqual(await a, { url: null, error: "worker stopped: out of memory" });
    assert.equal(slot.running, false);
    const b = slot.request({ url: "b" });
    f.made[1].reply(0, { url: "B" });
    assert.deepEqual(await b, { url: "B" });
    slot.stop("test end");
});

test("worker slot: an idle worker is terminated after its last answer, and a request before then keeps it", async () => {
    const f = fakeWorkers();
    const slot = createWorkerSlot(f.start, 5, COMPACT_FAILED);
    const a = slot.request({ url: "a" });
    f.made[0].reply(0, { url: "A" });
    await a;
    const b = slot.request({ url: "b" });
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.made[0].terminated, 0, "a pending request keeps the worker");
    f.made[0].reply(1, { url: "B" });
    await b;
    await new Promise((r) => setTimeout(r, 20));
    assert.equal(f.made[0].terminated, 1);
    assert.equal(slot.running, false);
});

// --- the thumbnail slice's row for compaction: two slots, a thumbnail timeout in one ---

test("worker slot: a thumbnail timeout kill leaves a compaction in flight running, and it completes with its own bytes", async () => {
    const compactW = fakeWorkers(), thumbW = fakeWorkers();
    const compact = createWorkerSlot(compactW.start, 60_000, COMPACT_FAILED);
    const thumbs = createWorkerSlot(thumbW.start, 60_000, THUMB_FAILED);
    const host = createThumbHost({ send: (req, transfer) => thumbs.request({ ...req }, transfer), kill: () => thumbs.stop("a thumbnail took too long"), timeoutMs: 10 });

    const shot = compact.request({ url: "data:image/png;base64,SHOT" });
    const thumb = host.draw({ bytes: new ArrayBuffer(4), width: 1, height: 1 });
    await tick();
    assert.equal(thumbW.made.length, 1);
    assert.deepEqual(await thumb, { refused: "timeout" }, "the thumbnail times out");
    assert.equal(thumbW.made[0].terminated, 1, "its worker is killed");
    assert.equal(compactW.made[0].terminated, 0, "the compaction's worker is not");
    assert.equal(compact.pending, 1, "the compaction still waits on its own worker");
    // the killed thumbnail worker answering late reaches nobody
    thumbW.made[0].onmessage?.({ data: { id: 1, thumb: { image: "X", width: 1, height: 1 } } });
    compactW.made[0].reply(0, { url: "data:image/webp;base64,SHOT" });
    assert.deepEqual(await shot, { url: "data:image/webp;base64,SHOT" }, "the compaction completes with its own reply");
    compact.stop("test end");
    thumbs.stop("test end");
});

test("worker slot: a compaction worker crash fails only compactions, with their stated outcome, never a thumbnail", async () => {
    const compactW = fakeWorkers(), thumbW = fakeWorkers();
    const compact = createWorkerSlot(compactW.start, 60_000, COMPACT_FAILED);
    const thumbs = createWorkerSlot(thumbW.start, 60_000, THUMB_FAILED);
    const shot = compact.request({ url: "data:image/png;base64,SHOT" });
    const t = thumbs.request({ thumb: { width: 1, height: 1 } });
    compactW.made[0].crash("boom");
    assert.deepEqual(await shot, { url: null, error: "worker stopped: boom" });
    assert.equal(thumbs.pending, 1);
    thumbW.made[0].reply(0, { thumb: { image: "T", width: 1, height: 1 } });
    assert.deepEqual(await t, { thumb: { image: "T", width: 1, height: 1 } });
    compact.stop("test end");
    thumbs.stop("test end");
});
