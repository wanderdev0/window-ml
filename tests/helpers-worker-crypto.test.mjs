// helpers-worker-crypto.test.mjs — the WebCrypto tests/helpers.js gives a loaded worker: its digests are the real ones, and need no wait on the thread pool.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { workerCrypto } = createRequire(import.meta.url)("./helpers");
const text = new TextEncoder().encode("https://site.example\npage0001");

test("a digest is WebCrypto's own, for every shape of input a worker passes", async () => {
    const c = workerCrypto(), wide = new Uint8Array([9, ...text, 9]);
    for (const alg of ["SHA-1", "SHA-256", { name: "SHA-384" }, "sha-512"]) {
        for (const data of [text, text.buffer, new DataView(text.buffer), wide.subarray(1, -1), new Uint8Array()]) {
            const got = await c.subtle.digest(alg, data);
            assert.ok(got instanceof ArrayBuffer);
            assert.deepEqual(new Uint8Array(got), new Uint8Array(await crypto.subtle.digest(alg, data)), JSON.stringify(alg));
        }
    }
    await assert.rejects(c.subtle.digest("MD5", text), { name: "NotSupportedError" });
});

test("a digest is there before the next timer or immediate, whatever the thread pool is doing", async () => {
    let done = false;
    void workerCrypto().subtle.digest("SHA-256", text).then(() => { done = true; });
    await new Promise((r) => process.nextTick(() => queueMicrotask(r)));
    for (let i = 0; i < 5; i++) await null;
    assert.equal(done, true);
});

test("the rest is the host's WebCrypto, and a test's own crypto on the global is passed through", async () => {
    const c = workerCrypto();
    assert.match(c.randomUUID(), /^[0-9a-f-]{36}$/);
    assert.equal(c.getRandomValues(new Uint8Array(4)).length, 4);
    const key = await c.subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt"]);
    assert.equal((await c.subtle.exportKey("raw", key)).byteLength, 32);
    const real = Object.getOwnPropertyDescriptor(globalThis, "crypto"), mine = { subtle: {} };
    Object.defineProperty(globalThis, "crypto", { configurable: true, value: mine });
    try { assert.equal(workerCrypto(), mine); } finally { Object.defineProperty(globalThis, "crypto", real); }
});
