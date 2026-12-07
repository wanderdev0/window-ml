// Differential test of every base64-of-bytes implementation in src/. Private ones are copied VERBATIM (cited file:line).
import test from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { bytesToB64 } from "../../../src/pdf/pdf-wire.ts";
import { base64Of as shPut } from "../../../src/shell/sh-put.ts";

const chunked = (b) => { let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(bin); };
// src/archive/db.ts:341 toBase64 (data)
const dbToBase64 = (data) => { let bin = ""; for (let i = 0; i < data.length; i += 0x8000) bin += String.fromCharCode(...data.subarray(i, i + 0x8000)); return btoa(bin); };
// src/backup/backup-format.ts:137 b64
const backupB64 = (b) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
// src/raster.ts:58 bytesToBase64
const rasterB64 = (bytes) => { let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
// src/session/fs-serve.ts:21 toB64
const fsServeB64 = (b) => { let s = ""; for (let i = 0; i < b.length; i += 0x8000) s += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(s); };
// src/sw/tab-favicons.ts:15 base64
const faviconB64 = (bytes) => { let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };
// src/ml/ml-fs.ts:196 toB64 (hand-rolled alphabet, no btoa)
const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
const mlFsB64 = (b) => { let s = ""; for (let i = 0; i < b.length; i += 3) { const x = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0); s += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (i + 1 < b.length ? B64[(x >> 6) & 63] : "=") + (i + 2 < b.length ? B64[x & 63] : "="); } return s; };
// src/secret-fake.ts:256 toBase64
const secretFakeB64 = (b) => { let bin = ""; for (let i = 0; i < b.length; i += 0x8000) bin += String.fromCharCode(...b.subarray(i, i + 0x8000)); return btoa(bin); };
// src/sw/sw-image-fetch.ts:41 toBase64 (3*8192 chunks, per-byte fromCharCode)
const imgFetchB64 = (bytes) => { const CHUNK = 3 * 8192; let out = ""; for (let i = 0; i < bytes.length; i += CHUNK) { const part = bytes.subarray(i, i + CHUNK); let bin = ""; for (let j = 0; j < part.length; j++) bin += String.fromCharCode(part[j]); out += btoa(bin); } return out; };
// src/hub/keys.ts:364 (per-byte loop over `for (const b of encoded)`)
const keysB64 = (encoded) => { let bin = ""; for (const b of encoded) bin += String.fromCharCode(b); return btoa(bin); };
// src/hub/keyring.ts:97 (single spread; stack-unsafe)
const keyringB64 = (v) => btoa(String.fromCharCode(...v));
// src/sw/ml-wire-serve.ts:112 (accepts ArrayBuffer or any view)
const wireServeB64 = (v) => { const bytes = ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v); let bin = ""; for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000)); return btoa(bin); };

const impls = { chunked, dbToBase64, backupB64, rasterB64, fsServeB64, faviconB64, mlFsB64, secretFakeB64, imgFetchB64, keysB64, wireServeB64, "pdf-wire.bytesToB64 (import)": bytesToB64, "sh-put.base64Of (import)": shPut };
const safeOnly = ["keyringB64"];
const inputs = {
    empty: new Uint8Array(0),
    one: Uint8Array.of(255), two: Uint8Array.of(0, 128), three: Uint8Array.of(1, 2, 3),
    all256: Uint8Array.from({ length: 256 }, (_, i) => i),
    ...Object.fromEntries([0x8000 - 1, 0x8000, 0x8000 + 1, 3 * 0x8000 + 7, 3 * 8192, 3 * 8192 + 1].map((n) => [`rand${n}`, new Uint8Array(randomBytes(n))])),
    rand1MB: new Uint8Array(randomBytes(1 << 20)),
};

for (const [iname, bytes] of Object.entries(inputs)) {
    test(`all impls agree with Buffer: ${iname} (${bytes.length} B)`, () => {
        const want = Buffer.from(bytes).toString("base64");
        for (const [name, fn] of Object.entries(impls)) assert.equal(fn(bytes), want, name);
    });
}

test("keyring.ts:97 single-spread agrees on small input, overflows the stack on large", () => {
    const small = inputs.all256;
    assert.equal(keyringB64(small), Buffer.from(small).toString("base64"));
    let threw = null; try { keyringB64(new Uint8Array(1 << 20)); } catch (e) { threw = e; }
    console.log("keyring 1MB spread ->", threw ? `${threw.constructor.name}: ${threw.message}` : "no throw");
    assert.ok(threw instanceof RangeError);
});

test("stack safety: naive spread of 1MB overflows, every chunked impl survives", () => {
    assert.throws(() => String.fromCharCode(...new Uint8Array(1 << 20)), RangeError);
    for (const [n, fn] of Object.entries(impls)) assert.doesNotThrow(() => fn(inputs.rand1MB), n);
});

test("input types: ArrayBuffer / number[] / Uint16Array / subarray view", () => {
    const u8 = inputs.rand32769 ?? inputs.rand32768;
    const want = Buffer.from(u8).toString("base64");
    const report = {};
    const forms = { ArrayBuffer: u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength), "number[]": Array.from(u8), Buffer: Buffer.from(u8), "Uint8Array view with offset": new Uint8Array(new Uint8Array([9, 9, ...u8, 9]).buffer, 2, u8.length) };
    for (const [n, fn] of Object.entries({ ...impls, keyringB64 })) {
        report[n] = {};
        for (const [fname, input] of Object.entries(forms)) {
            let r; try { r = fn(input) === want ? "ok" : "WRONG"; } catch (e) { r = "throws " + e.constructor.name; }
            report[n][fname] = r;
        }
    }
    console.table(report);
    // wire-serve is the only one that takes an ArrayBuffer
    assert.equal(report.wireServeB64.ArrayBuffer, "ok");
    for (const [n, r] of Object.entries(report)) if (n !== "wireServeB64") assert.notEqual(r.ArrayBuffer, "ok", n + " unexpectedly accepts ArrayBuffer");
});

test("DataView/Uint16Array input to wire-serve covers the whole view bytes", () => {
    const u16 = new Uint16Array([0x0102, 0x0304]);
    assert.equal(wireServeB64(u16), Buffer.from(u16.buffer).toString("base64"));
    // Others treat each element as one char code: a Uint16Array is mis-encoded.
    // Others treat each element as one char code: a code above 255 makes btoa throw.
    assert.throws(() => chunked(u16), /character|Invalid/i);
});
