// secret-vault.test.mjs — the encrypted record of one stored secret and the key that opens it (src/sw/secret-vault.ts): what a record shows, what makes it refuse to open, and that the key is made once and cannot be read. IndexedDB is fake-indexeddb. Run: node scripts/test.mjs --files tests/secret-vault.test.mjs
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBObjectStore } from "fake-indexeddb";
import { sealSecret, openSecret, isSealedSecret, loadVaultKey, makeVaultKey, VaultError } from "../src/sw/secret-vault.ts";
import { valueForms, REGISTRY_MAX_VALUE } from "../src/secret-registry.ts";

const VALUE = "correct-horse-battery";
beforeEach(() => { globalThis.indexedDB = new IDBFactory(); });

// --- a record round-trips and shows nothing ---

test("every kind of value the registry admits comes back as it was, and all of them make records of one size", async () => {
    const k = await makeVaultKey("registry");
    const values = [VALUE, "12345678", "pässwörd-日本語", "x".repeat(REGISTRY_MAX_VALUE), "😀".repeat(REGISTRY_MAX_VALUE), "half \ud83d of a pair", "nul\u0000inside", "trailing zeros\u0000\u0000"];
    const sizes = new Set();
    for (const v of values) {
        const r = await sealSecret(k, "registry", "A", v);
        assert.equal(await openSecret(k, "registry", "A", r), v);
        sizes.add(JSON.stringify(r).length);
    }
    assert.equal(sizes.size, 1);
});

test("a value longer than the registry admits, which an older store may hold, still comes back", async () => {
    const k = await makeVaultKey("registry");
    const long = "ab😀".repeat(5000);
    assert.equal(await openSecret(k, "registry", "A", await sealSecret(k, "registry", "A", long)), long);
});

test("a record holds the value in none of the forms the scrub looks for, and sealing twice gives two records", async () => {
    const k = await makeVaultKey("registry");
    const a = await sealSecret(k, "registry", "A", VALUE), b = await sealSecret(k, "registry", "A", VALUE);
    const text = JSON.stringify(a) + atob(a.data);
    for (const f of valueForms(VALUE)) assert.ok(!text.includes(f), f);
    assert.notEqual(a.iv, b.iv);
    assert.notEqual(a.data, b.data);
});

// --- what does not open ---

test("a record under another name, another key, or with any part changed does not open, and the error is the same", async () => {
    const k = await makeVaultKey("registry");
    const r = await sealSecret(k, "registry", "A", VALUE);
    const flip = (s) => (s[0] === "A" ? "B" : "A") + s.slice(1);
    const other = { keyId: k.keyId, key: await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]) };
    const bad = {
        name: [k, "B", r], key: [other, "A", r], keyId: [{ ...k, keyId: "x" }, "A", r],
        iv: [k, "A", { ...r, iv: flip(r.iv) }], data: [k, "A", { ...r, data: flip(r.data) }], cut: [k, "A", { ...r, data: r.data.slice(0, 40) }],
        notBase64: [k, "A", { ...r, data: "%%%" }], version: [k, "A", { ...r, v: 2 }], purpose: [k, "A", { ...r, purpose: "view" }], empty: [k, "A", {}],
    };
    for (const [why, [key, name, rec]] of Object.entries(bad))
        await assert.rejects(openSecret(key, "registry", name, rec), (e) => e instanceof VaultError && e.message === "a stored secret could not be opened", why);
    assert.equal(await openSecret(k, "registry", "A", r), VALUE);   // the control: the untouched record opens
});

test("only the exact form that is written counts as a record", async () => {
    const r = await sealSecret(await makeVaultKey("registry"), "registry", "A", VALUE);
    assert.ok(isSealedSecret(r, "registry"));
    for (const x of [null, [], "x", {}, { ...r, extra: 1 }, { ...r, v: 2 }, { ...r, iv: 1 }, { name: "A", value: VALUE }]) assert.ok(!isSealedSecret(x, "registry"));
});

// --- the key ---

test("the key is made once, is the same after a restart, and cannot be exported", async () => {
    assert.equal(await loadVaultKey("registry"), null);
    const [a, b] = await Promise.all([makeVaultKey("registry"), makeVaultKey("registry")]);
    const again = await loadVaultKey("registry");
    assert.equal(a.keyId, b.keyId);
    assert.equal(again.keyId, a.keyId);
    // Same id is not enough: a record of the one has to open with the other.
    assert.equal(await openSecret(again, "registry", "A", await sealSecret(b, "registry", "A", VALUE)), VALUE);
    for (const f of ["raw", "jwk"]) await assert.rejects(crypto.subtle.exportKey(f, again.key));
});

test("a key that cannot be stored is an error, never a key that only lives in memory", async (t) => {
    t.mock.method(IDBObjectStore.prototype, "add", () => { throw new DOMException("full", "QuotaExceededError"); });
    await assert.rejects(makeVaultKey("registry"), { name: "QuotaExceededError" });
    assert.equal(await loadVaultKey("registry"), null);
});

test("a stored key of an unknown form is an error, not a missing key, so nothing is written over it", async () => {
    await makeVaultKey("registry");
    const db = await new Promise((r) => { const q = indexedDB.open("ml-secret-vault", 1); q.onsuccess = () => r(q.result); });
    await new Promise((r) => { const tx = db.transaction("keys", "readwrite"); tx.objectStore("keys").put({ keyId: "later", wrapped: 1 }, "registry"); tx.oncomplete = r; });
    db.close();
    await assert.rejects(loadVaultKey("registry"), VaultError);
    await assert.rejects(makeVaultKey("registry"), VaultError);
});
