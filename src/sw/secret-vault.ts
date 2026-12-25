// secret-vault.ts — encrypts one secret value into a record that can be stored, and keeps the key that opens it (SECRET_HANDLES.md, "Where the value is held").

import { defineState } from "../state-registry";

/** The IndexedDB database that holds the keys: one record per purpose, in no `chrome.storage` area and in no backup. */
const DB_NAME = "ml-secret-vault";
const KEYS = "keys";

/** What a record is for. Each purpose has a key of its own, and a record of one purpose does not open as another's. */
export type VaultPurpose = "registry";

/** The version of the record's form, part of what the encryption authenticates. */
const RECORD_VERSION = 1;

/** The encrypted bytes are padded to a multiple of this, so a record's size shows no length. The longest value the
 *  registry admits (512 code points, 2,048 bytes) and its length take one block. */
const BLOCK = 4096;

/** The bytes in front of the value that hold its length. */
const HEAD = 4;

/** One encrypted value, as stored. `iv` and `data` are base64. */
export interface SealedSecret { v: typeof RECORD_VERSION; purpose: VaultPurpose; keyId: string; iv: string; data: string }

/** A key and the name records know it by. The key is non-extractable: it can be used, never read. */
export interface VaultKey { keyId: string; key: CryptoKey }

/** A record or a key that cannot be used. It carries nothing of what was stored. */
export class VaultError extends Error {
    constructor(message: string) { super(message); this.name = "VaultError"; }
}

/** A stored key of a form this version does not know: a newer version may have made it. */
export class VaultKeyUnknown extends VaultError {
    constructor() { super("the stored key is not one this version knows"); this.name = "VaultKeyUnknown"; }
}

defineState({
    id: "secrets.vault-key", scope: "browser", realm: "worker", audience: "never", lostOn: [],
    describe: "The key the stored secrets are encrypted under: one per browser profile, which script can use and never read, never synced, backed up or shown. Without it the stored secrets cannot be read and have to be entered again.",
});

/**
 * Runs one transaction on the keys, in a connection of its own.
 * @param mode `readonly` or `readwrite`
 * @param ask the request to make
 * @returns the request's result, once the transaction has COMMITTED
 */
async function onKeys<T>(mode: IDBTransactionMode, ask: (keys: IDBObjectStore) => IDBRequest<T>): Promise<T> {
    if (typeof indexedDB === "undefined") throw new VaultError("there is no store for the key");
    const db = await new Promise<IDBDatabase>((res, rej) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(KEYS); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    });
    try {
        return await new Promise<T>((res, rej) => {
            // Strict: a record under a key that a power cut then loses could never be opened again.
            const tx = db.transaction(KEYS, mode, { durability: "strict" });
            const req = ask(tx.objectStore(KEYS));
            tx.oncomplete = () => res(req.result);
            tx.onabort = () => rej(tx.error ?? new VaultError("the key's store refused the change"));
        });
    } finally { db.close(); }
}

/**
 * Whether a stored thing is a key this module made.
 * @param k the stored thing
 * @returns true for a key record whose key cannot be exported
 */
function isVaultKey(k: unknown): k is VaultKey {
    const r = k as Partial<VaultKey> | null | undefined;
    return typeof r?.keyId === "string" && !!r.key && r.key.extractable === false;
}

/**
 * The key of a purpose, when there is one.
 * @param purpose what the key is for
 * @returns the key, or null when none is stored
 * @throws {VaultKeyUnknown} for a stored key of an unknown form, and otherwise when the store cannot be read, which is
 *  not the same as holding no key
 */
export async function loadVaultKey(purpose: VaultPurpose): Promise<VaultKey | null> {
    const got: unknown = await onKeys("readonly", (keys) => keys.get(purpose));
    if (got === undefined) return null;
    if (!isVaultKey(got)) throw new VaultKeyUnknown();
    return got;
}

/**
 * The key of a purpose, made when there is none. Two callers at once get the same key: the first one stored stays.
 * @param purpose what the key is for
 * @returns the key, its write committed
 */
export async function makeVaultKey(purpose: VaultPurpose): Promise<VaultKey> {
    const held = await loadVaultKey(purpose);
    if (held) return held;
    const key = await crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
    // `add`, never `put`: a key another caller stored in between may already have records under it.
    try { await onKeys("readwrite", (keys) => keys.add({ keyId: crypto.randomUUID(), key }, purpose)); }
    catch (e) { if ((e as { name?: string } | null)?.name !== "ConstraintError") throw e; }
    const stored = await loadVaultKey(purpose);
    if (!stored) throw new VaultError("the key could not be stored");
    return stored;
}

/**
 * Deletes the key of a purpose. For a caller that has checked that no record under it is stored.
 * @param purpose what the key is for
 */
export async function dropVaultKey(purpose: VaultPurpose): Promise<void> {
    await onKeys("readwrite", (keys) => keys.delete(purpose));
}

/**
 * What the encryption authenticates beside the value: a record moved to another name or purpose does not open.
 * @param purpose the record's purpose
 * @param name the entry's name
 * @returns the bytes
 */
function boundTo(purpose: VaultPurpose, name: string): Uint8Array<ArrayBuffer> {
    return new TextEncoder().encode(JSON.stringify(["window.ml secret", RECORD_VERSION, purpose, name])) as Uint8Array<ArrayBuffer>;
}

/** Bytes as base64. */
const b64 = (b: Uint8Array): string => { let s = ""; for (const x of b) s += String.fromCharCode(x); return btoa(s); };
/** Base64 as bytes. */
const unb64 = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

/**
 * Encrypts one value under a new random `iv`.
 * @param k the purpose's key
 * @param purpose what the record is for
 * @param name the entry's name, which the record is bound to
 * @param value the value
 * @returns the record to store
 */
export async function sealSecret(k: VaultKey, purpose: VaultPurpose, name: string, value: string): Promise<SealedSecret> {
    // As UTF-16 code units, not UTF-8: whatever string is given comes back exactly.
    const used = HEAD + 2 * value.length;
    const plain = new Uint8Array(Math.ceil(used / BLOCK) * BLOCK);
    const view = new DataView(plain.buffer);
    view.setUint32(0, value.length);
    for (let i = 0; i < value.length; i++) view.setUint16(HEAD + 2 * i, value.charCodeAt(i));
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv, additionalData: boundTo(purpose, name) }, k.key, plain);
    return { v: RECORD_VERSION, purpose, keyId: k.keyId, iv: b64(iv), data: b64(new Uint8Array(data)) };
}

/**
 * Whether a stored thing has a record's form. It says nothing of whether the record opens.
 * @param r the stored thing
 * @param purpose the purpose it must be for
 * @returns true for exactly the form {@link sealSecret} writes
 */
export function isSealedSecret(r: unknown, purpose: VaultPurpose): r is SealedSecret {
    if (!r || typeof r !== "object" || Array.isArray(r)) return false;
    const o = r as Record<string, unknown>;
    return Object.keys(o).length === 5 && o.v === RECORD_VERSION && o.purpose === purpose
        && typeof o.keyId === "string" && typeof o.iv === "string" && typeof o.data === "string";
}

/**
 * Opens one record.
 * @param k the purpose's key
 * @param purpose what the record must be for
 * @param name the entry's name it must be bound to
 * @param record the stored record
 * @returns the value
 * @throws {VaultError} when it does not open, whatever the reason; the error says nothing of the record
 */
export async function openSecret(k: VaultKey, purpose: VaultPurpose, name: string, record: SealedSecret): Promise<string> {
    try {
        if (!isSealedSecret(record, purpose) || record.keyId !== k.keyId) throw new Error();
        const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(record.iv), additionalData: boundTo(purpose, name) }, k.key, unb64(record.data));
        const view = new DataView(plain);
        const n = view.getUint32(0);
        const units: string[] = [];
        for (let i = 0; i < n; i++) units.push(String.fromCharCode(view.getUint16(HEAD + 2 * i)));
        return units.join("");
    } catch { throw new VaultError("a stored secret could not be opened"); }
}
