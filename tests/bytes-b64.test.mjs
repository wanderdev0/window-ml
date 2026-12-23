// src/bytes-b64.ts: the one bytes-to-base64 helper, pinned against Node's Buffer at the chunk edges and at 1 MiB, with
// the input forms it takes, and the vault record that used to spread a whole key into one call.
import { test } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { createRequire } from "node:module";

const { bytesToB64, b64ToBytes } = await import("../src/contract/bytes-b64.ts");
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const { Keyring } = await import("../src/hub/keyring.ts");

// --- bytesToB64 against Buffer ---

test("bytesToB64 equals Buffer's base64 at 0, 1, 2, 3 bytes, every byte value, and the 0x8000 chunk edges", () => {
    const sizes = [0, 1, 2, 3, 256, 0x8000 - 1, 0x8000, 0x8000 + 1, 3 * 0x8000 + 7];
    for (const n of sizes) {
        const b = n === 256 ? Uint8Array.from({ length: 256 }, (_, i) => i) : new Uint8Array(randomBytes(n));
        assert.equal(bytesToB64(b), Buffer.from(b).toString("base64"), `${n} bytes`);
    }
});

test("bytesToB64 survives 1 MiB, where one spread into String.fromCharCode overflows the stack", () => {
    const b = new Uint8Array(randomBytes(1 << 20));
    assert.throws(() => String.fromCharCode(...b), RangeError, "the premise: a single spread cannot do this");
    assert.equal(bytesToB64(b), Buffer.from(b).toString("base64"));
    assert.deepEqual(b64ToBytes(bytesToB64(b)), b, "and it reads back");
});

// --- input forms ---

test("bytesToB64 takes an ArrayBuffer or any view and encodes exactly the bytes the view covers", () => {
    const u8 = new Uint8Array(randomBytes(40000));
    const want = Buffer.from(u8).toString("base64");
    assert.equal(bytesToB64(u8.buffer), want, "an ArrayBuffer is not silently empty");
    assert.equal(bytesToB64(Buffer.from(u8)), want);
    const padded = new Uint8Array([9, 9, ...u8, 9]);
    assert.equal(bytesToB64(padded.subarray(2, 2 + u8.length)), want, "an offset view stops at its own edges");
    const u16 = new Uint16Array([0x0102, 0x0304]);
    assert.equal(bytesToB64(u16), Buffer.from(u16.buffer).toString("base64"), "a wider view is its bytes, not its elements");
    assert.equal(bytesToB64(new DataView(u8.buffer, 5, 100)), Buffer.from(u8.subarray(5, 105)).toString("base64"));
});

test("b64ToBytes is null for text that is not base64", () => {
    assert.equal(b64ToBytes("not base64!"), null);
});

// --- the vault record of the keyring ---

test("a keyring vault record holds a 1 MiB byte string (it spread the whole key into one call before)", async () => {
    const m = new Map();
    const vault = { get: async (k) => m.get(k) ?? null, set: async (k, v) => { m.set(k, v); }, delete: async (k) => { m.delete(k); } };
    const big = new Uint8Array(randomBytes(1 << 20));
    const ring = await Keyring.open("k", new IDBFactory(), vault);
    await ring.savePaired({
        hubUrl: "wss://hub.test", hubName: "hub", accountRoot: new Uint8Array(32).fill(7),
        chain: [{ body: new Uint8Array([1]), signature: new Uint8Array(64) }], channelKey: big, pairedAtMs: 1,
    });
    assert.equal(JSON.parse(m.get("membership")).channelKey.$b, Buffer.from(big).toString("base64"));
    ring.close();
});
