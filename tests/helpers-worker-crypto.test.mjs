// helpers-worker-crypto.test.mjs — the WebCrypto tests/helpers.js gives a loaded worker: its digests are the real ones, and need no wait on the thread pool.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { workerCrypto, digestHold } = createRequire(import.meta.url)("./helpers");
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
});

test("what WebCrypto refuses is refused the same way: a name it does not know, and data that is no buffer", async () => {
    const c = workerCrypto();
    for (const alg of ["MD5", "SHA256", "sha1", { name: "SHA256" }, "", undefined]) {
        const real = await crypto.subtle.digest(alg, text).then(() => null, (e) => e.name);
        assert.ok(real, `precondition: WebCrypto refuses ${JSON.stringify(alg)}`);
        await assert.rejects(c.subtle.digest(alg, text), { name: real }, JSON.stringify(alg));
    }
    const shared = new SharedArrayBuffer(4);
    for (const data of ["text", undefined, null, 7, [1, 2], {}, new Blob(["x"]), shared, new Uint8Array(shared)]) {
        await assert.rejects(crypto.subtle.digest("SHA-256", data), { name: "TypeError" });
        await assert.rejects(c.subtle.digest("SHA-256", data), { name: "TypeError" }, Object.prototype.toString.call(data));
    }
});

test("a digest a test replaced is the one called, and a worker's replacement does not reach the host", async () => {
    const c = workerCrypto(), real = crypto.subtle.digest, mine = async () => "replaced";
    crypto.subtle.digest = mine;
    try { assert.equal(await c.subtle.digest("SHA-256", text), "replaced", "on the host's object"); } finally { delete crypto.subtle.digest; }
    assert.equal(crypto.subtle.digest, real);
    c.subtle.digest = mine;
    assert.equal(await c.subtle.digest("SHA-256", text), "replaced", "on the worker's object");
    assert.equal(crypto.subtle.digest, real, "the host keeps its own");
    assert.ok(await workerCrypto().subtle.digest("SHA-256", text) instanceof ArrayBuffer, "and so does the next worker");
});

test("a held digest answers only when it is released, with the same bytes; only the next match is held", async () => {
    const hold = digestHold(), c = workerCrypto(hold);
    hold.next((t) => t.endsWith("page0001"));
    let got = null;
    const first = c.subtle.digest("SHA-256", text).then((d) => { got = d; });
    const want = new Uint8Array(await crypto.subtle.digest("SHA-256", text));
    assert.deepEqual(new Uint8Array(await c.subtle.digest("SHA-256", text)), want, "a later one overtakes it");
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(hold.held(), true);
    assert.equal(got, null);
    hold.release();
    await first;
    assert.deepEqual(new Uint8Array(got), want);
    assert.equal(hold.held(), false);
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
