// snapshot-key.test.mjs — the key a saved Python state is verified under, its age mark, and the file it is saved as (src/python/snapshot-key.ts, src/python/snapshot-file.ts). IndexedDB is fake-indexeddb. Run: node scripts/test.mjs --files tests/snapshot-key.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { SNAPSHOT_KEY_DB, dropMark, isClean, loadSnapshotKey, makeSnapshotKey, readMark, signSnapshot, verifySnapshot, writeMark } from "../src/python/snapshot-key.ts";
import { TAG_BYTES, joinSnapshot, openSnapshot, signedBytes, splitSnapshot, tagName } from "../src/python/snapshot-file.ts";

beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

const HMAC = { name: "HMAC", hash: "SHA-256" };
const bytes = (s) => new TextEncoder().encode(s);

/** Put anything in one of the database's stores, as another writer would. */
async function plant(store, value, key) {
    const db = await new Promise((res, rej) => { const r = indexedDB.open(SNAPSHOT_KEY_DB); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    await new Promise((res, rej) => { const tx = db.transaction(store, "readwrite"); tx.objectStore(store).put(value, key); tx.oncomplete = res; tx.onabort = () => rej(tx.error); });
    db.close();
}

// --- the key ---

test("the key cannot be exported in any format, as made and as read back, and is for HMAC-SHA-256 only", async () => {
    for (const k of [await makeSnapshotKey(), await loadSnapshotKey()]) {
        for (const format of ["raw", "jwk", "pkcs8", "spki"]) await assert.rejects(crypto.subtle.exportKey(format, k), format);
        assert.deepEqual([k.extractable, k.algorithm.name, k.algorithm.hash.name, [...k.usages].sort()], [false, "HMAC", "SHA-256", ["sign", "verify"]]);
    }
});

test("two callers at once get one key, and it stays the same key after", async () => {
    await Promise.all([makeSnapshotKey(), makeSnapshotKey()]);
    const tags = await Promise.all([signSnapshot(bytes("a")), signSnapshot(bytes("a"))]);
    assert.deepEqual(tags[0], tags[1]);
    assert.equal(await verifySnapshot(bytes("a"), tags[0]), true);
    assert.equal(await verifySnapshot(bytes("b"), tags[0]), false);
});

test("a check with no key answers no and makes none", async () => {
    assert.equal(await verifySnapshot(bytes("a"), new Uint8Array(TAG_BYTES)), false);
    assert.equal(await loadSnapshotKey(), null);
});

for (const [what, algorithm, extractable, usages] of [
    ["that can be exported", HMAC, true, ["sign", "verify"]],
    ["for signing only", HMAC, false, ["sign"]],
    ["for verifying only", HMAC, false, ["verify"]],
    ["over SHA-512", { name: "HMAC", hash: "SHA-512" }, false, ["sign", "verify"]],
    ["over SHA-1", { name: "HMAC", hash: "SHA-1" }, false, ["sign", "verify"]],
    ["for AES-GCM", { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]],
]) test(`a stored key ${what} counts as no key, and the next image replaces it`, async () => {
    await makeSnapshotKey();
    const k = await crypto.subtle.generateKey(algorithm, extractable, usages);
    await plant("keys", k, "mac");
    // Signed with the planted key itself: its own tag must not pass either.
    if (usages.includes("sign")) assert.equal(await verifySnapshot(bytes("a"), new Uint8Array(await crypto.subtle.sign("HMAC", k, bytes("a")))), false);
    assert.equal(await loadSnapshotKey(), null);
    const tag = await signSnapshot(bytes("a"));
    assert.equal(await verifySnapshot(bytes("a"), tag), true);
    assert.equal((await loadSnapshotKey()).extractable, false);
});

test("a stored thing that only looks like a key counts as no key", async () => {
    await makeSnapshotKey();
    await plant("keys", { type: "secret", extractable: false, algorithm: { name: "HMAC", hash: { name: "SHA-256" } }, usages: ["sign", "verify"] }, "mac");
    assert.equal(await loadSnapshotKey(), null);
});

// --- the age mark ---

test("only a clean mark that names this image reads as clean", async () => {
    assert.equal(await isClean("s", "t1"), false, "no mark");
    await writeMark("s", { state: "clean", tag: "t1" });
    assert.equal(await isClean("s", "t1"), true);
    assert.equal(await isClean("s", "t2"), false, "another image");
    assert.equal(await isClean("other", "t1"), false, "another session");
    await writeMark("s", { state: "cells-after", tag: "t1" });
    assert.equal(await isClean("s", "t1"), false);
    for (const odd of ["clean", null, 1, { state: "clean" }, { state: "Clean", tag: "t1" }, { state: true, tag: "t1" }]) {
        await plant("marks", odd, "s");
        assert.equal(await isClean("s", "t1"), false, JSON.stringify(odd));
        assert.equal(await readMark("s"), undefined);
    }
    await writeMark("s", { state: "clean", tag: "t1" });
    await dropMark("s");
    assert.equal(await readMark("s"), undefined);
});

test("a mark that cannot be read is not clean, and a write that fails says so", async (t) => {
    await writeMark("s", { state: "clean", tag: "t1" });
    t.mock.method(IDBObjectStore.prototype, "get", () => { throw new Error("no"); });
    assert.equal(await isClean("s", "t1"), false);
    t.mock.method(IDBObjectStore.prototype, "put", () => { throw new Error("full"); });
    await assert.rejects(writeMark("s", { state: "cells-after", tag: "t1" }), /full/);
});

// --- the file ---

test("a file comes apart into what it was made from", async () => {
    const record = bytes('{"v":1}'), image = crypto.getRandomValues(new Uint8Array(5000)), tag = await signSnapshot(await signedBytes(record, image));
    const got = await splitSnapshot(joinSnapshot(record, tag, image));
    assert.deepEqual([got.record, got.tag, new Uint8Array(await got.image.arrayBuffer())], [record, tag, image]);
    assert.match(tagName(tag), /^[0-9a-f]{64}$/);
});

test("any byte changed, cut or added is refused, wherever it is", async () => {
    const record = bytes('{"v":1}'), image = bytes("the image"), tag = await signSnapshot(await signedBytes(record, image));
    const whole = new Uint8Array(await joinSnapshot(record, tag, image).arrayBuffer());
    const passes = async (b) => !!await openSnapshot(new Blob([b]), verifySnapshot);
    assert.equal(await passes(whole), true);
    for (let i = 0; i < whole.length; i++) { const b = whole.slice(); b[i] ^= 1; assert.equal(await passes(b), false, `byte ${i} changed`); }
    for (let n = 0; n < whole.length; n++) assert.equal(await passes(whole.slice(0, n)), false, `cut to ${n} bytes`);
    assert.equal(await passes(new Uint8Array([...whole, 0])), false, "a byte added");
});

test("a record swapped between two files of one key is refused", async () => {
    const make = async (r, i) => { const record = bytes(r), image = bytes(i); return { record, image, tag: await signSnapshot(await signedBytes(record, image)) }; };
    const a = await make('{"v":1}', "image a"), b = await make('{"v":2}', "image b"), opens = (record, tag, image) => openSnapshot(joinSnapshot(record, tag, image), verifySnapshot);
    for (const x of [a, b]) assert.ok(await opens(x.record, x.tag, x.image));
    for (const [r, t, i] of [[b, a, a], [a, b, a], [a, a, b], [a, b, b], [b, a, b], [b, b, a]]) assert.equal(await opens(r.record, t.tag, i.image), null);
});

test("the buffer handed back is the one that was hashed, and a file of the wrong length is refused before any hash", async (t) => {
    const record = bytes("{}"), image = bytes("the image"), file = joinSnapshot(record, await signSnapshot(await signedBytes(record, image)), image);
    const digest = t.mock.method(crypto.subtle, "digest");
    const got = await openSnapshot(file, verifySnapshot);
    assert.deepEqual(got.image, image);
    assert.equal(digest.mock.callCount(), 1);
    assert.equal(digest.mock.calls[0].arguments[1], got.image);
    let asked = 0;
    for (const bad of [file.slice(0, file.size - 1), new Blob([file, "x"])]) assert.equal(await openSnapshot(bad, async () => { asked++; return true; }), null);
    assert.deepEqual([digest.mock.callCount(), asked], [1, 0]);
});

test("a byte cannot move between the record and the image and keep the tag", async () => {
    const a = await signedBytes(bytes("ab"), bytes("cd")), b = await signedBytes(bytes("abc"), bytes("d"));
    assert.notDeepEqual(a, b);
});

test("a record stated longer than the file, or than any record, is refused", async () => {
    const good = new Uint8Array(await joinSnapshot(bytes("{}"), new Uint8Array(TAG_BYTES), new Uint8Array(0)).arrayBuffer());
    for (const n of [3, 0xffffffff]) { const b = good.slice(); new DataView(b.buffer).setUint32(8, n, true); assert.equal(await splitSnapshot(new Blob([b])), null); }
});
