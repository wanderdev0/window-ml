// registry-encryption.test.mjs — the registered secrets are stored encrypted: the upgrade of the older list step by step
// with a crossing during each, the changes over every stored form, what cannot be read and why, and what an extension page
// is told (docs/spec/SECRET_HANDLES.md, "The scrub as built"). The fixtures are what a version of the code wrote: they are
// read, never written again.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { IDBFactory } from "fake-indexeddb";

const KEY = "ml_secret_registry";
const fixture = (f) => JSON.parse(readFileSync(new URL(`./fixtures/secret-registry/${f}`, import.meta.url), "utf8"));
const V1 = fixture("v1-list.json"), V2 = fixture("v2-sealed.json");
const [A] = V1.one, B = { name: "OTHER_TOKEN", value: "another-secret-4402" }, C = { name: "THIRD_TOKEN", value: "third-secret-90210" };
const BAD = (name) => ({ name, value: { later: true } });

/** Chrome's storage as the worker meets it: keys come back sorted, and a set fires a change event later. */
const store = { data: {}, listeners: [], onSet: null, sets: 0 };
const sorted = (v) => (Array.isArray(v) ? v.map(sorted) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) : v);
globalThis.chrome = {
    storage: {
        local: {
            get: async (d) => ({ ...(d ?? {}), ...structuredClone(store.data) }),
            set: async (o) => {
                store.sets++;
                if (store.onSet) await store.onSet();
                store.data = { ...store.data, ...sorted(o) };
                if (KEY in o) setImmediate(() => { for (const f of store.listeners) f({ [KEY]: { newValue: sorted(o[KEY]) } }, "local"); });
            },
        },
        sync: { get: async (d) => ({ ...(d ?? {}), chatUrl: "http://host/api/chat/completions", apiKey: "", model: "m" }) },
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: (f) => store.listeners.push(f) },
    },
    runtime: { id: "x", getURL: (p) => `chrome-extension://x/${p}` },
};
globalThis.indexedDB = new IDBFactory();
const R = await import("../src/sw/sw-secret-registry.ts");
const T = await import("../src/sw/registry-store.ts");
const V = await import("../src/sw/secret-vault.ts");
const P = await import("../src/secret-registry.ts");
const S = await import("../src/sw/sw-scrub.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");
/** Every housekeeping record made, in order. */
const records = [];
housekeeping.record = (r) => { records.push(r); };

const stored = () => store.data[KEY];
const text = () => JSON.stringify(stored() ?? null);
const op = (o, name, value) => R.secretRegistryOp({ op: o, name, value });
const crossed = async (...es) => (await S.forModel(es.map((e) => `<${e.value}>`).join(" "))).text;
const marks = (...es) => es.map((e) => `<[REDACTED:${e.name}]>`).join(" ");
/** How many encryptions, openings and new keys are going on: they run on other threads, so no count of turns covers them. */
let going = 0;
for (const k of ["encrypt", "decrypt", "generateKey"]) {
    const proto = Object.getPrototypeOf(crypto.subtle), real = proto[k];
    proto[k] = async function (...a) { going++; try { return await real.apply(this, a); } finally { going--; } };
}
/** Until nothing has been going on for 20 turns in a row; throws after 5,000 tries. */
async function settle() {
    for (let i = 0, quiet = 0; quiet < 20; i++) {
        if (i === 5000) throw new Error("never settled");
        quiet = going ? 0 : quiet + 1;
        await new Promise((r) => (going ? setTimeout(r, 1) : setImmediate(r)));
    }
}
/** A worker started over `v`: nothing in memory, the first read made, the upgrade not. */
async function start(v) {
    if (v !== undefined) store.data = { [KEY]: sorted(v) };
    R._coldRegistryForTest();
    await R.registryReady().catch(() => {});
}
/** The key's store fails every open, as a browser that does not give the key. */
const noKeyStore = () => { globalThis.indexedDB = { open() { throw new Error("no database"); } }; };
/** The change event of what is stored now, as Chrome sends it. */
const announce = () => { for (const f of store.listeners) f({ [KEY]: { newValue: stored() } }, "local"); };
/** Puts a record straight into the key's database. */
async function putKey(record) {
    await V.makeVaultKey("registry");
    const db = await new Promise((r) => { const q = indexedDB.open("ml-secret-vault", 1); q.onsuccess = () => r(q.result); });
    await new Promise((r) => { const tx = db.transaction("keys", "readwrite"); tx.objectStore("keys").put(record, "registry"); tx.oncomplete = r; });
    db.close();
}
/** The stored thing is the encrypted form, opens to `es` in order, and holds no form of any value. */
async function encrypted(es) {
    assert.deepEqual(Object.keys(stored()).sort(), ["entries", "v"]);
    assert.deepEqual(T.readableEntries(await T.openRegistry(stored())), es);
    for (const s of P.registrySubs(es)) assert.ok(!text().includes(s.find), `a form of ${s.name} is stored`);
}
beforeEach(async () => { await settle(); store.data = {}; store.onSet = null; globalThis.indexedDB = new IDBFactory(); await start(); });

// --- the upgrade of the older list ---

test("upgrade: every list an earlier version wrote is in force before anything is encrypted, then stored encrypted in its order", async () => {
    for (const [what, list] of Object.entries(V1)) {
        await start(list);
        const before = JSON.stringify(R.registrySubsNow());
        assert.equal(R.registryIsReady(), true, what);
        assert.deepEqual(stored(), sorted(list), `${what}: read, not written`);
        await R._upgradeForTest();
        if (list.length) await encrypted(list); else assert.deepEqual(stored(), []);
        await settle();
        await start();
        assert.equal(JSON.stringify(R.registrySubsNow()), before, `${what}: a restart scrubs the same forms`);
        assert.deepEqual(R.registryEntriesNow(), list, `${what}: the same order, so the same fakes`);
    }
});

test("upgrade: a list stored by another writer while the older one is being encrypted is left as it is", async () => {
    const real = crypto.subtle.encrypt;
    for (const later of [[C], [A, BAD("HALF")], { v: 9 }]) {
        await start([A, B]);
        let wrote = 0;
        crypto.subtle.encrypt = async function (...a) { if (!wrote++) store.data = { [KEY]: sorted(later) }; return real.apply(this, a); };
        try { await R._upgradeForTest(); } finally { crypto.subtle.encrypt = real; }
        assert.equal(wrote, 2, "both were being encrypted");
        assert.deepEqual(stored(), sorted(later));
    }
});

test("upgrade: a failure at each step leaves the older list as it was and in force, and the next start finishes with one key", async () => {
    const real = { encrypt: crypto.subtle.encrypt, decrypt: crypto.subtle.decrypt };
    const steps = {
        "2, the key": () => noKeyStore(),
        "3, encrypting": () => { crypto.subtle.encrypt = async () => { throw new Error("stopped"); }; },
        "3, the comparison": () => { crypto.subtle.decrypt = async () => new Uint8Array(4096).buffer; },
        "4, the write": () => { store.onSet = async () => { throw new Error("stopped"); }; },
    };
    for (const [step, fail] of Object.entries(steps)) {
        globalThis.indexedDB = new IDBFactory();
        const db = globalThis.indexedDB;
        await start([A, B]);
        const at = records.length;
        fail();
        await R._upgradeForTest();
        assert.deepEqual(stored(), sorted([A, B]), `step ${step}`);
        assert.equal(await crossed(A, B), marks(A, B), `step ${step}`);
        const made = records.slice(at);
        assert.equal(made.length, 1);
        assert.deepEqual(made[0], { level: "warn", subsystem: "secrets", kind: "registry-not-encrypted" }, "the whole record");
        Object.assign(crypto.subtle, real); delete crypto.subtle.encrypt; delete crypto.subtle.decrypt;
        store.onSet = null; globalThis.indexedDB = db;
        const held = await V.loadVaultKey("registry");
        await start();
        await R._upgradeForTest();
        await encrypted([A, B]);
        if (held) assert.equal(stored().entries[0].keyId, held.keyId, "no second key");
        await settle();
    }
});

test("upgrade: a text that crosses during each step is scrubbed", async () => {
    await start([A, B]);
    const seen = [];
    const during = (o, m) => { const f = o[m]; o[m] = async function (...a) { seen.push([m, await crossed(A, B)]); return f.apply(this, a); }; return () => { delete o[m]; }; };
    const undo = ["generateKey", "encrypt", "decrypt"].map((m) => during(crypto.subtle, m));
    store.onSet = async () => { seen.push(["set", await crossed(A, B)]); };
    await R._upgradeForTest();
    undo.forEach((f) => f());
    assert.deepEqual([...new Set(seen.map(([m]) => m))], ["generateKey", "encrypt", "decrypt", "set"]);
    for (const [m, out] of seen) assert.equal(out, marks(A, B), m);
    await encrypted([A, B]);
});

test("upgrade: an add, an enter-again and a remove sent while it runs land after it", async () => {
    await start([A, B]);
    const all = [R._upgradeForTest(), op("add", C.name, C.value), op("add", A.name, "a-newer-value-5150"), op("remove", B.name)];
    await Promise.all(all);
    await encrypted([{ name: A.name, value: "a-newer-value-5150" }, C]);
    await settle();
    assert.equal(await crossed(C), marks(C));
});

test("upgrade: a list with an entry that cannot be read is not touched, and nothing is recorded", async () => {
    const list = [A, BAD("LATER")];
    await start(list);
    const n = store.sets;
    records.length = 0;
    await R._upgradeForTest();
    assert.equal(store.sets, n);
    assert.deepEqual(stored(), sorted(list));
    assert.deepEqual(records, [], "the entry's own record was made by the read");
});

test("the encrypted form an earlier build wrote still opens under its key, and its records stay as they are", async () => {
    const key = await crypto.subtle.importKey("raw", Buffer.from(V2.testKey.raw, "base64"), "AES-GCM", false, ["encrypt", "decrypt"]);
    await putKey({ keyId: V2.testKey.keyId, key });
    await start(V2.stored);
    assert.deepEqual(R.registryEntriesNow(), V2.holds);
    assert.deepEqual((await op("add", C.name, C.value)).data, { names: [...V2.holds.map((e) => e.name), C.name], count: 3, encrypted: true });
    assert.deepEqual(stored().entries.slice(0, 2), sorted(V2.stored.entries), "a record is not written again");
});

// --- the changes ---

test("an add to an empty store is stored encrypted, scrubbed at once, and again after a restart", async () => {
    assert.deepEqual(await op("add", A.name, A.value), { data: { names: [A.name], count: 1, encrypted: true } });
    assert.equal(await crossed(A), marks(A));
    await encrypted([A]);
    await settle();
    await start();
    assert.equal(await crossed(A), marks(A));
});

test("every admitted value makes a record of one size", async () => {
    await op("add", "SHORT", "12345678");
    await op("add", "LONG", "\u{1F511}".repeat(512));
    const [a, b] = stored().entries;
    assert.equal(a.data.length, b.data.length);
});

test("a change event still opening the list when an own later change lands is dropped", async () => {
    await op("add", A.name, A.value);
    await settle();
    const listeners = store.listeners.splice(0), real = crypto.subtle.decrypt;   // the own change sends no event of its own
    let open;
    const held = new Promise((r) => { open = r; });
    let waiting = 0;
    crypto.subtle.decrypt = async (...a) => { if (!waiting++) await held; return real.apply(crypto.subtle, a); };
    try {
        for (const f of listeners) f({ [KEY]: { newValue: stored() } }, "local");
        await settle();
        assert.equal(waiting, 1, "the event is not opening the list");
        await op("add", B.name, B.value);
        open();
        await settle();
        assert.equal(await crossed(A, B), marks(A, B));
    } finally { crypto.subtle.decrypt = real; store.listeners.push(...listeners); }
});

test("a change event whose store read fails leaves the crossings closed until the next read", async () => {
    await op("add", A.name, A.value);
    await settle();
    assert.equal(R.registryIsReady(), true);
    const real = chrome.storage.local.get;
    chrome.storage.local.get = async () => { throw new Error("no read"); };
    try { announce(); await settle(); } finally { chrome.storage.local.get = real; }
    assert.equal(R.registryIsReady(), false);
    assert.equal(await crossed(A), marks(A), "the next crossing reads again");
});

test("a listener hears a change to an encrypted list, once", async () => {
    await op("add", A.name, A.value);
    await settle();
    let heard = 0;
    R.onRegistryChanged(() => { heard++; });
    announce();
    await settle();
    assert.equal(heard, 1);
});

test("own changes sent together are in force in their order, and stay so after their events", async () => {
    await op("add", A.name, A.value);
    await op("add", B.name, B.value);
    await settle();
    assert.deepEqual(R.registryEntriesNow(), [A, B]);
    await Promise.all([op("remove", A.name), op("add", C.name, C.value)]);
    assert.deepEqual(R.registryEntriesNow(), [B, C]);
    await settle();
    assert.deepEqual(R.registryEntriesNow(), [B, C]);
});

test("no key: an add is refused and nothing is stored, over every form; a remove works and leaves an older list old", async () => {
    for (const v of [undefined, [A, B]]) {
        globalThis.indexedDB = new IDBFactory();
        store.data = {};
        await start(v);
        noKeyStore();
        const was = text();
        assert.deepEqual(await op("add", C.name, C.value), { error: "The browser did not provide the encryption key, so the value was not saved. Restart the browser, then enter it again." });
        assert.equal(text(), was);
        assert.ok(!(await crossed(C)).includes("REDACTED"), "a value that was not saved is not registered");
        if (v) { assert.deepEqual(await op("remove", A.name), { data: { names: [B.name], count: 1 } }); assert.deepEqual(stored(), sorted([B])); }
    }
});

test("no key: a remove that leaves an older list old records that it is not encrypted", async () => {
    await start([A, B]);
    noKeyStore();
    records.length = 0;
    await op("remove", B.name);
    assert.deepEqual(stored(), sorted([A]));
    assert.deepEqual(records.map((r) => r.kind), ["registry-not-encrypted"]);
});

test("a key read that fails once refuses the add and leaves the stored key as it was", async () => {
    await op("add", A.name, A.value);
    await settle();
    const { keyId } = stored().entries[0];
    await start([B]);
    const real = globalThis.indexedDB, was = text();
    let opens = 0;
    globalThis.indexedDB = { open: (...a) => { if (!opens++) throw new Error("no database"); return real.open(...a); } };
    let r;
    try { r = await op("add", C.name, C.value); } finally { globalThis.indexedDB = real; }
    assert.ok("error" in r);
    assert.equal(text(), was);
    assert.equal((await V.loadVaultKey("registry")).keyId, keyId);
});

test("an older list with an entry to repair: a new name is refused by name, and no new value is ever stored in the old form", async () => {
    const say = async (list) => { await start(list); const was = text(); const r = await op("add", C.name, C.value); assert.equal(text(), was); return r.error; };
    const names = (n) => Array.from({ length: n }, (_, i) => BAD(`BAD_${i}`));
    const each = "The value was not saved. First enter again or remove each secret that cannot be read: ";
    assert.equal(await say([A, ...names(1)]), `${each}BAD_0.`);
    assert.equal(await say([A, ...names(4)]), `${each}BAD_0, BAD_1, BAD_2, BAD_3.`);
    assert.equal(await say([A, ...names(5)]), `${each}BAD_0, BAD_1, BAD_2 and 2 more.`);
    assert.equal(await say([A, 7]), "The value was not saved. First remove each entry that cannot be read.");
    assert.equal(await say([A, 7, ...names(1)]), "The value was not saved. First enter again or remove BAD_0, and remove each entry that has no name.");
    assert.equal(await say([A, 7, ...names(6)]), "The value was not saved. First enter again or remove BAD_0, BAD_1, BAD_2 and 3 more, and remove each entry that has no name.");
});

test("two entries to repair: the first entered again is a record in its place and the crossings stay closed; the second stores the whole list encrypted in one write", async () => {
    await start([A, BAD(B.name), BAD(C.name)]);
    const r = await op("add", B.name, B.value);
    assert.deepEqual(r, { data: { names: [A.name, B.name], count: 3, plain: true, unreadable: { names: [C.name], unnamed: 0, whole: false } } });
    assert.ok(Array.isArray(stored()), "still the older list");
    assert.deepEqual(stored()[0], A);
    assert.equal(stored()[1].name, B.name);
    assert.ok(!text().includes(B.value));
    assert.equal(R.registryIsReady(), false);
    await settle();
    const n = store.sets;
    assert.deepEqual(await op("add", C.name, C.value), { data: { names: [A.name, B.name, C.name], count: 3, encrypted: true } });
    assert.equal(store.sets, n + 1);
    await encrypted([A, B, C]);
    assert.equal(await crossed(A, B, C), marks(A, B, C));
});

test("the last repair is the commit point: a write that fails leaves the older list with the entry still to repair", async () => {
    const list = [A, BAD(B.name)];
    await start(list);
    store.onSet = async () => { throw new Error("stopped"); };
    await assert.rejects(op("add", B.name, B.value));
    assert.deepEqual(stored(), sorted(list));
    assert.equal(R.registryIsReady(), false);
    store.onSet = null;
    await op("remove", B.name);
    await encrypted([A]);
});

const NAME_IS_A_VALUE = { error: "The name is the same as a secret's value. Choose a different name." };
const VALUE_IS_A_NAME = { error: "The value is the same as a saved secret's name. Remove that secret first, then add it under a different name." };

for (const form of ["older", "encrypted"]) {
    test(`over an ${form} list, a name that is a secret's value and a value that is a stored name are refused, and nothing is stored or recorded`, async () => {
        const HELD = { name: "HELD_KEY", value: "STORED_VALUE_1" };
        if (form === "older") await start([HELD]);
        else { await start([]); await op("add", HELD.name, HELD.value); await settle(); }
        const before = text(), said = records.length;
        assert.deepEqual(await op("add", HELD.value, "abcdefgh"), NAME_IS_A_VALUE);
        assert.deepEqual(await op("add", "SAME_TEXT_1", "SAME_TEXT_1"), NAME_IS_A_VALUE);
        assert.deepEqual(await op("add", "NEW_KEY", HELD.name), VALUE_IS_A_NAME);
        assert.equal(text(), before);
        assert.equal(records.length, said, "no record");
        assert.equal(await crossed(HELD), marks(HELD), "the stored entry is still in force");
        assert.ok((await op("add", "NEW_KEY", "abcdefgh")).data, "another pair is added");
    });
}

test("an entry that cannot be read has its name compared, and no value", async () => {
    await start([BAD("UNREAD_KEY")]);
    assert.deepEqual(await op("add", "UNREAD_KEY", "UNREAD_KEY"), NAME_IS_A_VALUE);
    assert.ok((await op("add", "UNREAD_KEY", "abcdefgh")).data, "entered again");
});

test("upgrade: a stored pair whose name is its value loads, is scrubbed, is encrypted with the rest and can be removed, and then its name takes a new value", async () => {
    const PAIR = { name: "SAME_TEXT_1", value: "SAME_TEXT_1" };
    await start([PAIR, B]);
    assert.equal(await crossed(PAIR, B), marks(PAIR, B));
    await R._upgradeForTest();
    assert.ok(!text().includes(B.value), "control: stored encrypted");
    await start();
    assert.equal(await crossed(PAIR, B), marks(PAIR, B));
    assert.deepEqual(await op("add", PAIR.name, "abcdefgh"), NAME_IS_A_VALUE, "not replaced in place");
    assert.deepEqual((await op("remove", PAIR.name)).data.names, [B.name]);
    assert.equal(await crossed(B), marks(B));
    assert.deepEqual((await op("add", PAIR.name, "abcdefgh")).data.names, [B.name, PAIR.name], "its name is free once it is gone");
});

// --- what cannot be read, and why ---

/** Stores A and B encrypted, then lets `spoil` change the stored thing, and starts a worker over it. */
async function spoiled(spoil) {
    await start([A, B]);
    await R._upgradeForTest();
    await settle();
    const v = structuredClone(stored());
    const next = await spoil(v) ?? v;
    await start(next);
    return JSON.stringify(sorted(next));
}
const why = async () => (await op("list")).data;

test("a record that does not open closes the crossings, names its entry, says why and is left as stored", async () => {
    const cases = {
        "moved to another name": [(v) => { v.entries[1].name = C.name; }, C.name, "damaged"],
        "two records with their names exchanged": [(v) => { [v.entries[0].name, v.entries[1].name] = [B.name, A.name]; }, null, "damaged"],
        "a changed byte": [(v) => { v.entries[1].data = `${v.entries[1].data[0] === "A" ? "B" : "A"}${v.entries[1].data.slice(1)}`; }, B.name, "damaged"],
        "under another key": [(v) => { v.entries[1].keyId = "another"; }, B.name, "key-missing"],
    };
    for (const [what, [spoil, name, reason]] of Object.entries(cases)) {
        const was = await spoiled(spoil);
        assert.equal(R.registryIsReady(), false, what);
        const got = await crossed(A, B);
        for (const e of [A, B]) assert.ok(!got.includes(e.value), what);
        const u = (await why()).unreadable;
        assert.deepEqual(u.why, [reason], what);
        if (name) assert.deepEqual(u.names, [name], what);
        assert.equal(JSON.stringify(stored()), was, `${what}: the store is untouched`);
        assert.equal(R.registryNeedsRepair(), true);
    }
});

test("a pair in the clear inside the encrypted form, and a list with a further key, are not read", async () => {
    await spoiled((v) => { v.entries.push(C); });
    assert.deepEqual((await why()).unreadable, { names: [C.name], unnamed: 0, whole: false });
    await spoiled((v) => ({ ...v, keyId: "x" }));
    assert.deepEqual((await why()).unreadable, { names: [], unnamed: 0, whole: true });
});

test("a record in an older list follows the same rules: moved to another name or not opening, it is repaired by name", async () => {
    await start([A, BAD(B.name), BAD(C.name)]);
    await op("add", B.name, B.value);
    await settle();
    const half = structuredClone(stored());
    for (const spoil of [(l) => { l[1].name = "MOVED"; }, (l) => { l[1].iv = l[1].iv.split("").reverse().join(""); }]) {
        const list = structuredClone(half).slice(0, 2);
        spoil(list);
        await start(list);
        assert.deepEqual((await why()).unreadable, { names: [list[1].name], unnamed: 0, whole: false, why: ["damaged"] });
        assert.equal(R.registryIsReady(), false);
        await op("add", list[1].name, B.value);
        await encrypted([A, { name: list[1].name, value: B.value }]);
        await settle();
    }
});

test("the key is gone: each name is listed, the first entered again makes a new key, and the crossings open after the last", async () => {
    await spoiled(() => { globalThis.indexedDB = new IDBFactory(); });
    assert.deepEqual(await why(), { names: [], count: 2, encrypted: true, unreadable: { names: [A.name, B.name], unnamed: 0, whole: false, why: ["key-missing"] } });
    await op("add", A.name, A.value);
    assert.equal(R.registryIsReady(), false);
    assert.notEqual(stored().entries[0].keyId, stored().entries[1].keyId, "a record under each key, side by side");
    const got = await crossed(A);
    assert.ok(!got.includes(A.value));
    await op("remove", B.name);
    await encrypted([A]);
    assert.equal(await crossed(A), marks(A));
});

test("the key is not given: said so, an add is refused, a remove works, and the values are back once the browser gives it", async () => {
    let db;
    await spoiled(() => { db = globalThis.indexedDB; noKeyStore(); });
    assert.deepEqual((await why()).unreadable.why, ["key-not-given"]);
    assert.match((await op("add", A.name, A.value)).error, /did not provide the encryption key/);
    await op("remove", B.name);
    globalThis.indexedDB = db;
    await start();
    assert.equal(await crossed(A), marks(A));
});

test("a key of a form this version does not know: only the whole can be removed, and a value can be added after that", async () => {
    await spoiled(() => putKey({ keyId: "later", key: { form: "later" } }));
    assert.deepEqual((await why()).unreadable, { names: [], unnamed: 0, whole: true, why: ["newer"] });
    assert.match((await op("add", C.name, C.value)).error, /cannot be read, so nothing can be added/);
    assert.ok("error" in await op("remove", A.name));
    await op("drop-unreadable");
    assert.deepEqual(stored(), []);
    await op("add", C.name, C.value);
    await encrypted([C]);
});

test("a key of a form this version does not know, over a list with nothing under it, is replaced by the write that needs one, and that is recorded with nothing of the key", async () => {
    const made = [];
    for (const change of [["add", C.name, C.value], ["add", A.name, C.value]]) {
        await putKey({ keyId: "later-key-id", key: { form: "later" } });
        store.data = {};
        await start();
        records.length = 0;
        assert.ok("data" in await op(...change));
        await encrypted([{ name: change[1], value: change[2] }]);
        made.push(...records);
    }
    assert.deepEqual(made, Array(2).fill({ level: "warn", subsystem: "secrets", kind: "registry-key-replaced" }));
});

test("a key of a form this version does not know stays while an entry that may be under it is stored", async () => {
    await putKey({ keyId: "later-key-id", key: { form: "later" } });
    await start([A, BAD(B.name)]);
    records.length = 0;
    const before = text();
    for (const e of [C, B, A]) assert.match((await op("add", e.name, e.value)).error, e === C ? /First enter again or remove/ : /First remove each entry that cannot be read/);
    assert.equal(text(), before);
    await assert.rejects(V.loadVaultKey("registry"), V.VaultKeyUnknown);
    assert.deepEqual(records, []);
    assert.ok("data" in await op("remove", B.name));
    await encrypted([A]);
    assert.deepEqual(records.map((r) => r.kind), ["registry-key-replaced"]);
});

test("an entry whose name the registry would not admit cannot be read, is counted without a name, and goes with those that have none", async () => {
    await start([A, { name: "not a name", value: B.value }]);
    assert.deepEqual(await why(), { names: [A.name], count: 2, plain: true, unreadable: { names: [], unnamed: 1, whole: false } });
    await op("drop-unreadable");
    await encrypted([A]);
});

test("a list under a key of a form this version does not know: an entry in the clear beside it is listed and scrubbed, and is not removed alone", async () => {
    await op("add", B.name, B.value);
    await settle();
    const [sealed] = structuredClone(stored().entries);
    await putKey({ keyId: "later-key-id", key: { form: "later" } });
    await start([A, sealed]);
    const was = text();
    assert.deepEqual((await op("list")).data.names, [A.name]);
    assert.ok(R.registrySubsNow().some((s) => s.name === A.name), "its value is not scrubbed");
    assert.ok("error" in await op("remove", A.name));
    assert.equal(text(), was);
});

test("an encrypted list with one damaged record: nothing is said to be in the clear, and a new name is stored", async () => {
    await op("add", A.name, A.value);
    await op("add", B.name, B.value);
    await settle();
    const v = structuredClone(stored());
    v.entries[1].data = (v.entries[1].data[0] === "A" ? "B" : "A") + v.entries[1].data.slice(1);
    await start(v);
    const { data } = await op("list");
    assert.deepEqual(data.unreadable, { names: [B.name], unnamed: 0, whole: false, why: ["damaged"] });
    assert.ok(!("plain" in data));
    assert.ok("data" in await op("add", C.name, C.value));
    assert.deepEqual(stored().entries.map((e) => e.name), [A.name, B.name, C.name]);
});

test("a sealed value the registry would not admit is damaged", async () => {
    const record = await V.sealSecret(await V.makeVaultKey("registry"), "registry", A.name, "half-\ud800-character");
    await start({ v: 2, entries: [{ name: A.name, ...record }] });
    assert.deepEqual((await op("list")).data.unreadable, { names: [A.name], unnamed: 0, whole: false, why: ["damaged"] });
});

// --- what leaves the worker ---

test("no answer, record of the log, inspector row or error carries a value, a record's bytes or the key", async () => {
    const at = records.length;
    const answers = [await op("add", A.name, A.value), await op("list")];
    await spoiled((v) => { v.entries[1].data = v.entries[1].data.slice(4); });
    answers.push(await op("list"), await op("add", C.name, "short"), await op("remove", "NONE"));
    const { data, keyId } = stored().entries[0];
    const out = JSON.stringify([answers, records.slice(at)]);
    for (const secret of [A.value, B.value, data, keyId]) assert.ok(!out.includes(secret));
    const key = await V.loadVaultKey("registry");
    assert.equal(key.key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey("raw", key.key));
});
