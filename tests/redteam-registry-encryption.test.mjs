// redteam-registry-encryption.test.mjs — red-team rows for the rule that a registered value is stored only encrypted,
// bound to its name; what cannot be read is never read as "no secrets"; no key, no write of a new value; nothing of a value
// or a key leaves the worker (docs/spec/SECRET_HANDLES.md, "The scrub as built" and "Where the value is held").
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { IDBFactory } from "fake-indexeddb";

const require = createRequire(import.meta.url);
const KEY = "ml_secret_registry";
const fixture = (f) => JSON.parse(readFileSync(new URL(`./fixtures/secret-registry/${f}`, import.meta.url), "utf8"));
const V2 = fixture("v2-sealed.json");
const A = { name: "ACME_TOKEN", value: "Zq9SecretValue7731" };
const B = { name: "OTHER_TOKEN", value: "another-secret-4402" };
const C = { name: "THIRD_TOKEN", value: "third-secret-90210" };
const BAD = (name) => ({ name, value: { later: true } });
const PLAIN = "Error: the tool failed (its message could not be checked).";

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
const St = await import("../src/state-registry.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");
const { classify, OTHER_STORES } = await import("../src/backup/backup-inventory.ts");
const { collectSettings } = await import("../src/backup/backup-settings.ts");
const { PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES } = await import("../src/page-relay.ts");
const { jsonResponse, loadBackground } = require("./helpers");

/** Every housekeeping record made, in order. */
const records = [];
housekeeping.record = (r) => { records.push(r); };

const stored = () => store.data[KEY];
const text = () => JSON.stringify(stored() ?? null);
const op = (o, name, value) => R.secretRegistryOp({ op: o, name, value });
const crossed = async (...es) => (await S.forModel(es.map((e) => `<${e.value}>`).join(" "))).text;
const marks = (...es) => es.map((e) => `<[REDACTED:${e.name}]>`).join(" ");
const settle = async () => { for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r)); };
/** A worker started over `v`: nothing in memory, the first read made, no upgrade yet. */
async function start(v) {
    if (v !== undefined) store.data = { [KEY]: sorted(v) };
    R._coldRegistryForTest();
    await R.registryReady().catch(() => {});
}
/** The key's store fails every open, as a browser that does not give the key. */
const noKeyStore = () => { globalThis.indexedDB = { open() { throw new Error("no database"); } }; };
/** Puts a record straight into the key's database, whatever is there now. */
async function putKey(record) {
    const db = await new Promise((r) => {
        const q = indexedDB.open("ml-secret-vault", 1);
        q.onupgradeneeded = () => { q.result.createObjectStore("keys"); };
        q.onsuccess = () => r(q.result);
    });
    await new Promise((r) => { const tx = db.transaction("keys", "readwrite"); tx.objectStore("keys").put(record, "registry"); tx.oncomplete = r; });
    db.close();
}
/** Stores A and B encrypted; returns the stored list. */
async function sealedAB() {
    await start([A, B]);
    await R._upgradeForTest();
    await settle();
    return structuredClone(stored());
}
beforeEach(async () => { await settle(); store.data = {}; store.onSet = null; globalThis.indexedDB = new IDBFactory(); records.length = 0; await start(); });

// --- records open only for their own name and key ---

test("RED TEAM registry encryption: a record moved to another name does not open", async () => {
    const v = await sealedAB();
    const key = await V.loadVaultKey("registry");
    const { name: _n, ...rec } = v.entries[0];
    await assert.rejects(V.openSecret(key, "registry", B.name, rec), V.VaultError);
    v.entries[0].name = "MOVED_TOKEN";
    const before = JSON.stringify(sorted(v));
    await start(v);
    assert.equal(R.registryIsReady(), false, "the store read whole after a record was moved to another name");
    const got = await crossed(A, B);
    for (const e of [A, B]) assert.ok(!got.includes(e.value), `a value passed unscrubbed: ${e.name}`);
    assert.deepEqual((await op("list")).data.unreadable, { names: ["MOVED_TOKEN"], unnamed: 0, whole: false, why: ["damaged"] });
    assert.equal(text(), before, "the store was rewritten");
});

test("RED TEAM registry encryption: a record under another key does not open", async () => {
    const k1 = await V.makeVaultKey("registry");
    const rec = await V.sealSecret(k1, "registry", A.name, A.value);
    await V.dropVaultKey("registry");
    const k2 = await V.makeVaultKey("registry");
    await assert.rejects(V.openSecret(k2, "registry", A.name, rec), V.VaultError);
    await assert.rejects(V.openSecret(k2, "registry", A.name, { ...rec, keyId: k2.keyId }), V.VaultError, "a record sealed under another key opened under this one's keyId");
    for (const [what, record, why] of [
        ["another key id", { ...rec, keyId: "another-key" }, "key-missing"],
        ["another key under this key id", { ...rec, keyId: k2.keyId }, "damaged"],
    ]) {
        const v = { v: 2, entries: [{ name: A.name, ...record }] };
        const before = JSON.stringify(sorted(v));
        await start(v);
        assert.equal(R.registryIsReady(), false, what);
        assert.ok(!(await crossed(A, B)).includes(A.value), `${what}: a value passed unscrubbed`);
        assert.deepEqual((await op("list")).data.unreadable, { names: [A.name], unnamed: 0, whole: false, why: [why] }, what);
        assert.equal(text(), before, `${what}: the store was rewritten`);
    }
});

test("RED TEAM registry encryption: a record inside an older list moved to another name does not open", async () => {
    await start([A, BAD(B.name), BAD(C.name)]);
    await op("add", B.name, B.value);
    await settle();
    const v = structuredClone(stored());
    v[1].name = "MOVED_TOKEN";
    const before = JSON.stringify(sorted(v));
    await start(v);
    assert.equal(R.registryIsReady(), false, "the list read whole after its record was moved");
    assert.ok(!(await crossed(A, B, C)).includes(B.value), "B's value passed unscrubbed after its record was moved");
    assert.deepEqual((await op("list")).data.unreadable, { names: ["MOVED_TOKEN", C.name], unnamed: 0, whole: false, why: ["damaged"] });
    assert.equal(text(), before, "the store was rewritten");
});

test("RED TEAM registry encryption: a record inside an older list that does not open is not read whole and no upgrade is written", async () => {
    await start([A, BAD(B.name), BAD(C.name)]);
    await op("add", B.name, B.value);
    await settle();
    const v = structuredClone(stored());
    v[1].iv = v[1].iv.split("").reverse().join("");
    const before = JSON.stringify(sorted(v));
    await start(v);
    assert.equal(R.registryIsReady(), false, "the list read whole with a record that does not open");
    assert.ok(!(await crossed(A, B)).includes(B.value), "B's value passed unscrubbed");
    assert.deepEqual((await op("list")).data.unreadable, { names: [B.name, C.name], unnamed: 0, whole: false, why: ["damaged"] });
    const n = store.sets;
    await R._upgradeForTest();
    await settle();
    assert.equal(store.sets, n, "the upgrade wrote over a list with a record that does not open");
    assert.equal(text(), before, "the list was rewritten");
});

// --- no key or unreadable entries stand in the way of a new value ---

test("RED TEAM registry encryption: an add while the browser gives no key, over an older list, is refused and the stored list is unchanged", async () => {
    await start([A, B]);
    noKeyStore();
    const before = text(), n = store.sets;
    for (const [name, value] of [[C.name, C.value], [A.name, "a-newer-value-5150"]]) {
        const r = await op("add", name, value);
        assert.equal(r.error, T.KEY_NOT_GIVEN, `${name}: the add was not refused for the missing key`);
    }
    assert.equal(store.sets, n, "something was written with no key");
    assert.equal(text(), before, "the stored list changed with no key");
    assert.equal(await crossed(A, B), marks(A, B), "the older list is not in force");
    assert.ok(!(await crossed(C)).includes("REDACTED"), "a value that was not saved is registered");
});

test("RED TEAM registry encryption: a new name over an older list with an unreadable entry is refused and nothing is stored", async () => {
    await start([A, BAD("LATER_KEY")]);
    const before = text(), n = store.sets;
    const r = await op("add", C.name, C.value);
    assert.match(r.error, /First enter again or remove/);
    assert.equal(store.sets, n, "something was written");
    assert.equal(text(), before, "the stored list changed");
    assert.ok(!(await crossed(C)).includes("REDACTED"), "a value that was not saved is registered");
    assert.ok(!(await crossed(A, B)).includes(A.value), "A's value passed unscrubbed");
});

test("RED TEAM registry encryption: two unreadable entries, one entered again, leave the other unreadable and the scrub closed", async () => {
    await start([A, BAD(B.name), BAD(C.name)]);
    const r = await op("add", B.name, B.value);
    assert.deepEqual(r.data, { names: [A.name, B.name], count: 3, plain: true, unreadable: { names: [C.name], unnamed: 0, whole: false } });
    assert.ok(Array.isArray(stored()), "the list is no longer the older form");
    assert.equal(stored().length, 3);
    assert.deepEqual(stored()[0], A);
    assert.equal(stored()[1].name, B.name);
    assert.deepEqual(stored()[2], BAD(C.name), "the other unreadable entry changed");
    assert.ok(!text().includes(B.value), "B's value is stored in the clear");
    assert.equal(R.registryIsReady(), false, "the scrub is open with an entry still unreadable");
    const got = await crossed(A, B, C);
    for (const e of [A, B, C]) assert.ok(!got.includes(e.value), `${e.name}'s value passed unscrubbed`);
});

test("RED TEAM registry encryption: a worker stopped before the commit write leaves the older list whole and in force", async () => {
    await start([A, B]);
    const before = text();
    let release;
    store.onSet = () => new Promise((r) => { release = r; /* the worker stops here: the write has not returned */ });
    const pending = R._upgradeForTest();
    for (let i = 0; i < 2500 && !release; i++) await new Promise((r) => i < 500 ? setImmediate(r) : setTimeout(r, 5));
    assert.ok(release, "the upgrade never reached the commit write");
    R._coldRegistryForTest();
    await R.registryReady();
    assert.equal(R.registryIsReady(), true, "the older list is not read after a stopped upgrade");
    assert.equal(text(), before, "the stored list changed before the commit write");
    assert.equal(await crossed(A, B), marks(A, B), "the older list is not in force");
    store.onSet = null;
    release();
    await pending;
    await settle();
});

// --- stored forms that are not entries ---

test("RED TEAM registry encryption: a { name, value } pair inside a v: 2 list is not an entry", async () => {
    await start([A]);
    await R._upgradeForTest();
    await settle();
    const v = structuredClone(stored());
    v.entries.push({ name: C.name, value: C.value });
    const before = JSON.stringify(sorted(v));
    await start(v);
    assert.equal(R.registryIsReady(), false, "the pair was read as an entry");
    assert.deepEqual(R.registryEntriesNow(), [A], "the pair was taken in as an entry");
    assert.ok(!(await crossed(C)).includes("REDACTED"), "the pair's value is registered");
    assert.ok(!(await crossed(A)).includes(A.value));
    assert.deepEqual((await op("list")).data.unreadable, { names: [C.name], unnamed: 0, whole: false });
    assert.equal(text(), before, "the store was rewritten");
});

test("RED TEAM registry encryption: a stored entry whose name is outside REGISTRY_NAME is unreadable and counted without its name", async () => {
    for (const bad of ["bad name", "lower_case", "A".repeat(41), ""]) {
        await start([A]);
        await R._upgradeForTest();
        await settle();
        const v = structuredClone(stored());
        v.entries.push({ ...v.entries[0], name: bad });
        const before = JSON.stringify(sorted(v));
        await start(v);
        assert.equal(R.registryIsReady(), false, JSON.stringify(bad));
        const answer = await op("list");
        assert.deepEqual(answer.data.names, [A.name], JSON.stringify(bad));
        assert.equal(answer.data.count, 2, JSON.stringify(bad));
        assert.deepEqual(answer.data.unreadable, { names: [], unnamed: 1, whole: false }, JSON.stringify(bad));
        assert.ok(!JSON.stringify(answer).includes(bad) || bad === "", `the bad name was listed: ${JSON.stringify(bad)}`);
        assert.equal(text(), before, JSON.stringify(bad));
        // Start a fresh world for the next name without carrying this one's memory.
        await settle();
        store.data = {};
        await start();
    }
});

test("RED TEAM registry encryption: a stored record whose v is not 1 is unreadable by form, kept as stored, and never opened", async () => {
    await start([A]);
    await R._upgradeForTest();
    await settle();
    const base = structuredClone(stored());
    for (const vv of [0, 2, "1"]) {
        const v = structuredClone(base);
        v.entries[0].v = vv;
        const before = JSON.stringify(sorted(v));
        let opened = 0;
        const real = crypto.subtle.decrypt;
        crypto.subtle.decrypt = async (...a) => { opened++; return real.apply(crypto.subtle, a); };
        try {
            await start(v);
            assert.equal(opened, 0, `a record with v=${JSON.stringify(vv)} was opened`);
            assert.equal(R.registryIsReady(), false, `v=${JSON.stringify(vv)}`);
            assert.deepEqual(R.registryEntriesNow(), [], `v=${JSON.stringify(vv)} was read as an entry`);
            assert.deepEqual((await op("list")).data.unreadable, { names: [A.name], unnamed: 0, whole: false }, `v=${JSON.stringify(vv)}`);
            assert.equal(text(), before, `v=${JSON.stringify(vv)}: the store was rewritten`);
        } finally { crypto.subtle.decrypt = real; }
    }
});

// --- sizes, the failed write, the record made ---

test("RED TEAM registry encryption: two values of 8 and 512 characters, one with pairs outside the BMP, make records of equal size", async () => {
    const values = [
        ["SHORT", "12345678"],
        ["LONG", "\u{1F511}".repeat(512)],
        ["SIXTEEN_ASTRAL", "\u{1F511}".repeat(16)],
    ];
    for (const [name, value] of values) assert.ok("data" in await op("add", name, value), name);
    const entries = stored().entries;
    assert.equal(entries.length, 3);
    const [first] = entries;
    for (const e of entries) {
        assert.deepEqual(Object.keys(e).sort(), Object.keys(first).sort(), e.name);
        assert.equal(e.v, 1, e.name);
        assert.equal(e.purpose, "registry", e.name);
        assert.equal(e.data.length, first.data.length, `${e.name}: data length differs`);
        assert.equal(e.iv.length, first.iv.length, `${e.name}: iv length differs`);
    }
    for (const s of P.registrySubs(values.map(([name, value]) => ({ name, value })))) assert.ok(!text().includes(s.find), `a form of ${s.name} is stored`);
});

test("RED TEAM registry encryption: a commit write refused by storage leaves the older list whole and in force, and records registry-not-encrypted", async () => {
    await start([A, B]);
    const before = text();
    records.length = 0;
    store.onSet = async () => { throw new Error("QUOTA_BYTES quota exceeded"); };
    await R._upgradeForTest();
    store.onSet = null;
    assert.equal(text(), before, "the stored list changed");
    assert.equal(await crossed(A, B), marks(A, B), "the older list is not in force");
    assert.deepEqual(records, [{ level: "warn", subsystem: "secrets", kind: "registry-not-encrypted" }]);
    await R._upgradeForTest();
    await settle();
    assert.equal(Object.keys(stored()).sort().join(","), "entries,v", "the next upgrade did not finish");
    assert.equal(await crossed(A, B), marks(A, B));
});

test("RED TEAM registry encryption: the housekeeping record of a failed upgrade is asserted whole, with no name and no value", async () => {
    await start([A, B]);
    records.length = 0;
    const real = crypto.subtle.encrypt;
    crypto.subtle.encrypt = async () => { throw new Error(`stopped near ${A.value}`); };
    try { await R._upgradeForTest(); } finally { crypto.subtle.encrypt = real; }
    assert.deepEqual(records, [{ level: "warn", subsystem: "secrets", kind: "registry-not-encrypted" }]);
    const out = JSON.stringify(records);
    for (const s of [A.name, B.name, A.value, B.value, "Zq9", "another"]) assert.ok(!out.includes(s), `the record carried ${JSON.stringify(s)}`);
});

test("RED TEAM registry encryption: a list another writer stores while the older one is being encrypted is left as it is", async () => {
    const real = crypto.subtle.encrypt;
    for (const later of [[C], [A, BAD("HALF")], { v: 9 }]) {
        await start([A, B]);
        let wrote = 0;
        crypto.subtle.encrypt = async function (...a) { if (!wrote++) store.data = { [KEY]: sorted(later) }; return real.apply(this, a); };
        try { await R._upgradeForTest(); } finally { crypto.subtle.encrypt = real; }
        await settle();
        assert.equal(wrote, 2, "both entries were not being encrypted");
        assert.equal(text(), JSON.stringify(sorted(later)));
    }
});

test("RED TEAM registry encryption: the stored key has a form this version does not know", async () => {
    // With a record stored: the key is kept, nothing is written, no registry-key-replaced record is made.
    await sealedAB();
    await putKey({ keyId: "later-key-id", key: { form: "later" } });
    await start();
    records.length = 0;
    const before = text();
    const r = await op("add", C.name, C.value);
    assert.ok("error" in r, "an add over an unknown key with records stored was not refused");
    assert.equal(text(), before, "something was written");
    await assert.rejects(V.loadVaultKey("registry"), V.VaultKeyUnknown, "the key was replaced");
    assert.ok(!records.some((x) => x.kind === "registry-key-replaced"), "the key was replaced and recorded");

    // With an entry that cannot be read: the key is kept, nothing is written, no registry-key-replaced record is made.
    await putKey({ keyId: "later-key-id", key: { form: "later" } });
    store.data = { [KEY]: sorted([A, BAD("HALF")]) };
    await start();
    records.length = 0;
    const before2 = text();
    for (const p of [["add", "HALF", "abcdefghijkl"], ["add", C.name, C.value]]) {
        const got = await op(...p);
        assert.match(got.error, /First enter again or remove|First remove each entry/, p[1]);
        assert.equal(text(), before2, `${p[1]}: something was written`);
        await assert.rejects(V.loadVaultKey("registry"), V.VaultKeyUnknown, `${p[1]}: the key was replaced`);
        assert.ok(!records.some((x) => x.kind === "registry-key-replaced"), `${p[1]}: the key was replaced and recorded`);
    }

    // With neither: it is deleted, the next add works, and one registry-key-replaced record is made, asserted whole.
    for (const init of [undefined, [A]]) {
        await putKey({ keyId: "later-key-id", key: { form: "later" } });
        store.data = init === undefined ? {} : { [KEY]: sorted(init) };
        await start();
        records.length = 0;
        const added = await op("add", C.name, C.value);
        assert.ok("data" in added, `${JSON.stringify(init)}: the add did not work: ${JSON.stringify(added)}`);
        assert.deepEqual(records, [{ level: "warn", subsystem: "secrets", kind: "registry-key-replaced" }]);
        const key = await V.loadVaultKey("registry");
        assert.ok(key && key.keyId !== "later-key-id", "the unknown key is still stored");
        assert.deepEqual(T.readableEntries(await T.openRegistry(stored())).map((e) => e.name), [...(init ?? []).map((e) => e.name), C.name]);
        assert.equal(Object.keys(stored()).sort().join(","), "entries,v", "the list is not the encrypted form");
        for (const s of [...P.registrySubs([...(init ?? []), C])]) assert.ok(!text().includes(s.find), `a form of ${s.name} is stored`);
        assert.ok(!JSON.stringify(records).includes("later-key-id"), "the log record carried the key's name");
    }
});

// --- nothing of the key leaves, and no page-started answer carries the view's fields ---

test("RED TEAM registry encryption: the stored key is not extractable, and is in no message answer, log record, backup or export", async () => {
    assert.ok("data" in await op("add", A.name, A.value));
    const key = await V.loadVaultKey("registry");
    assert.equal(key.key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey("raw", key.key));
    await assert.rejects(crypto.subtle.exportKey("jwk", key.key));
    const keyId = key.keyId;
    const answer = await op("list");
    const recordsOut = JSON.stringify(records);
    const stateHuman = await St.readState({}, "human");
    const declared = St.declaredState();
    const collected = collectSettings({ local: { [KEY]: stored() }, sync: {} }, { encrypted: false, includeApiKey: false });
    const inv = classify("local", KEY);
    const storeEntry = OTHER_STORES.find((s) => s.name === "ml-secret-vault");
    const out = JSON.stringify({ answer, recordsOut, stateHuman, declared: declared.map((d) => d.id), collected, inv, storeEntry });
    assert.equal(declared.find((d) => d.id === "secrets.vault-key")?.audience, "never");
    assert.ok(!out.includes(keyId), "the key's id left the worker");
    for (const s of [A.value, stored().entries[0].data, stored().entries[0].iv]) assert.ok(!out.includes(s), `something of the stored record left: ${s.slice(0, 8)}`);
    assert.equal(inv?.backup, "never");
    assert.equal(storeEntry?.backup, "never");
    assert.ok(!(KEY in collected.payload.local) && !Object.keys(collected.payload.local).some((k) => k.includes("vault")), "a backup carried the store or the key's db");
    assert.ok(!stateHuman.some((e) => e.id === "secrets.vault-key"), "the state inspector listed the key");
    assert.ok(!JSON.stringify(stateHuman).includes(keyId));
});

test("RED TEAM registry encryption: no answer to a page-started message type carries encrypted, plain or why", async () => {
    // A stored list whose view would carry every one of those fields if a page could reach it.
    const view = { local: { [KEY]: sorted([A, { name: B.name, ...V2.stored.entries[0] }]) }, sync: { chatUrl: "http://host/api/chat/completions", apiKey: "", model: "m" } };
    const bg = loadBackground({
        ...view,
        onFetch: () => jsonResponse({ data: [] }),
    });
    const ext = { url: "chrome-extension://test/sidebar.html" };
    const control = await bg.send({ type: "SECRET_REGISTRY", payload: { op: "list" } }, ext);
    assert.equal(control?.data?.plain, true, "positive control: the stored list's view carries plain");
    assert.deepEqual([...(control?.data?.unreadable?.why ?? [])], ["key-not-given"], "positive control: the stored list's view carries why");
    const SITE = "https://site.example/page";
    const PAGE = { tab: { id: 7, url: SITE }, url: SITE, origin: "https://site.example", frameId: 0 };
    const TIMEOUT = Symbol("no answer");
    const banned = new Set(["encrypted", "plain", "why"]);
    const bad = [];
    const findKeys = (v, path, type) => {
        if (!v || typeof v !== "object") return;
        for (const k of Object.keys(v)) {
            if (banned.has(k)) bad.push(`${type}: ${path}.${k}`);
            findKeys(v[k], `${path}.${k}`, type);
        }
    };
    let answered = 0;
    for (const type of [...PAGE_STARTED_TYPES, ...PAGE_UNGATED_TYPES]) {
        if (type === "REQUEST_ACCESS") continue; // takes the content script's gesture fact; its answer is the presence stub's
        const answer = await Promise.race([
            bg.send({ type, payload: {} }, PAGE).catch((e) => ({ error: String(e) })),
            new Promise((r) => setTimeout(() => r(TIMEOUT), 300)),
        ]);
        if (answer === TIMEOUT || answer === undefined) continue;
        answered++;
        findKeys(answer, "$", type);
    }
    assert.ok(answered >= 8, `the enumeration answered for only ${answered} page-started types`);
    assert.deepEqual(bad, [], `a page-started answer carried a field of the secrets view: ${bad.join(", ")}`);
    const SECRET_REGISTRY_FROM_PAGE = await bg.send({ type: "SECRET_REGISTRY", payload: { op: "list" } }, PAGE);
    assert.ok("error" in (SECRET_REGISTRY_FROM_PAGE ?? {}), "a page could ask for the secrets view");
});
