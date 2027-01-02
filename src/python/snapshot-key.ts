// snapshot-key.ts — the key a saved Python state is verified under, and the age mark that says whether cells ran after it was saved.

// docs/spec/PYTHON_SNAPSHOT.md, "Integrity" and Conditions 4. Loaded by the offscreen document only. Both are in one
// IndexedDB database of the extension's own origin, which no page, no content script and no locked Python worker can open:
// losing the database loses the key, so every saved state then fails its check.

import { defineState } from "../state-registry";

/** The database's name. In no backup (`OTHER_STORES`, src/backup/backup-inventory.ts). */
export const SNAPSHOT_KEY_DB = "ml-python-snapshot";
const KEYS = "keys";
const MARKS = "marks";
/** The one key's name in its store. */
const KEY_ID = "mac";

defineState({
    id: "python.snapshotKey", scope: "browser", realm: "offscreen", audience: "never", lostOn: [],
    describe: "The key saved Python states are verified under: one per browser profile, which script can use and never read, never synced, backed up or shown. Without it every saved state is deleted.",
});
defineState({
    id: "python.snapshotAge", scope: "session", realm: "offscreen", audience: "human", lostOn: [],
    describe: "Whether a cell ran after the session's Python state was last saved. It chooses the words a restore is told with, and nothing else.",
    read: ({ runId }) => runId ? readMark(runId).catch(() => undefined) : undefined,
});

/**
 * What the age mark says of one image: `tag` is that image's MAC, in hex. `restoring` stands while a worker is becoming
 * it: one found later is a restore that never finished, whatever ended it.
 */
export interface AgeMark { state: "clean" | "cells-after"; tag: string; restoring?: true }

/**
 * Run one transaction in a connection of its own.
 * @param store the store it is on
 * @param mode `readonly` or `readwrite`
 * @param ask makes the requests; `give` sets what the call answers
 * @returns what was given, once the transaction has COMMITTED
 */
async function onStore<T>(store: string, mode: IDBTransactionMode, ask: (s: IDBObjectStore, give: (v: T) => void) => void): Promise<T> {
    const db = await new Promise<IDBDatabase>((res, rej) => {
        const req = indexedDB.open(SNAPSHOT_KEY_DB, 1);
        req.onupgradeneeded = () => { req.result.createObjectStore(KEYS); req.result.createObjectStore(MARKS); };
        req.onsuccess = () => res(req.result);
        req.onerror = () => rej(req.error);
    });
    try {
        return await new Promise<T>((res, rej) => {
            // Strict: a mark lost in a power cut would leave "clean" on an older image.
            const tx = db.transaction(store, mode, { durability: "strict" });
            let out: T;
            tx.oncomplete = () => res(out);
            tx.onabort = () => rej(tx.error ?? new Error("the store refused the change"));
            ask(tx.objectStore(store), (v) => { out = v; });
        });
    } finally { db.close(); }
}

/**
 * Whether a stored thing is a key this module would have made: HMAC-SHA-256, not extractable, for signing and verifying
 * and nothing else. Any other counts as no key, whatever its tags would say.
 * @param k the stored thing
 */
export function isSnapshotKey(k: unknown): k is CryptoKey {
    if (!(k instanceof CryptoKey) || k.type !== "secret" || k.extractable !== false) return false;
    const a = k.algorithm as Partial<HmacKeyAlgorithm>;
    return a.name === "HMAC" && a.hash?.name === "SHA-256" && [...k.usages].sort().join() === "sign,verify";
}

/** The key, or null when there is none or what is stored is not one ({@link isSnapshotKey}). */
export function loadSnapshotKey(): Promise<CryptoKey | null> {
    return onStore<CryptoKey | null>(KEYS, "readonly", (s, give) => {
        const req = s.get(KEY_ID);
        req.onsuccess = () => give(isSnapshotKey(req.result) ? req.result : null);
    });
}

/** The key, made when there is none to use. Two callers at once get the same one: the first stored stays. */
export async function makeSnapshotKey(): Promise<CryptoKey> {
    const held = await loadSnapshotKey();
    if (held) return held;
    const made = await crypto.subtle.generateKey({ name: "HMAC", hash: "SHA-256" }, false, ["sign", "verify"]);
    return onStore<CryptoKey>(KEYS, "readwrite", (s, give) => {
        const req = s.get(KEY_ID);
        req.onsuccess = () => {
            if (isSnapshotKey(req.result)) { give(req.result); return; }
            s.put(made, KEY_ID);
            give(made);
        };
    });
}

/**
 * The tag over some bytes, under the profile's key, which is made here when there is none.
 * @param bytes what to sign (`signedBytes`, snapshot-file.ts)
 */
export async function signSnapshot(bytes: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    return new Uint8Array(await crypto.subtle.sign("HMAC", await makeSnapshotKey(), bytes));
}

/**
 * Whether a tag is the one this profile's key gives those bytes. False with no key: none is made for a check.
 * @param bytes what was signed
 * @param tag the tag stored beside them
 */
export async function verifySnapshot(bytes: Uint8Array<ArrayBuffer>, tag: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const key = await loadSnapshotKey();
    return !!key && await crypto.subtle.verify("HMAC", key, tag, bytes);
}

/**
 * A session's age mark as stored, or undefined when there is none or it is not one this version writes.
 * @param session the session hash
 */
export function readMark(session: string): Promise<AgeMark | undefined> {
    return onStore<AgeMark | undefined>(MARKS, "readonly", (s, give) => {
        const req = s.get(session);
        req.onsuccess = () => {
            const m = req.result as Partial<AgeMark> | undefined;
            give((m?.state === "clean" || m?.state === "cells-after") && typeof m.tag === "string" ? { state: m.state, tag: m.tag, ...(m.restoring ? { restoring: true } : {}) } : undefined);
        };
    });
}

/**
 * Whether no cell was posted after this image was saved. Anything in doubt is no: no mark, an unreadable one, another
 * value, or a mark that names another image.
 * @param session the session hash
 * @param tag the image's MAC, in hex
 */
export async function isClean(session: string, tag: string): Promise<boolean> {
    const mark = await readMark(session).catch(() => undefined);
    return mark?.state === "clean" && mark.tag === tag;
}

/**
 * Write a session's age mark. It rejects when the write did not commit, and then the caller deletes the image.
 * @param session the session hash
 * @param mark the mark
 */
export function writeMark(session: string, mark: AgeMark): Promise<void> {
    return onStore<void>(MARKS, "readwrite", (s) => { s.put({ state: mark.state, tag: mark.tag, ...(mark.restoring ? { restoring: true } : {}) }, session); });
}

/**
 * Delete a session's age mark, with its image.
 * @param session the session hash
 */
export function dropMark(session: string): Promise<void> {
    return onStore<void>(MARKS, "readwrite", (s) => { s.delete(session); });
}
