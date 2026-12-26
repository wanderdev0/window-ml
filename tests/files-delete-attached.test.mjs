// files-delete-attached.test.mjs — the person's delete of one attached file, from `deleteSessionFile` to the copies of the run, the stored bytes, the journal and the live turn's line.
// Spec: docs/spec/FILE_MANAGE.md, "The commands" and "The order of a delete". The steps one by one are tests/files-delete-store.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { fileId } from "../src/pointers/file-pointer.ts";
import { ValueStore } from "../src/pointers/value-store.ts";
import { maskName } from "../src/secret-mask.ts";
import { createFilesSource } from "../src/python/files-source.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
globalThis.indexedDB = new IDBFactory();   // the value store the worker modules open

// The worker's browser: set up BEFORE the worker modules are imported.
const SECRET = "hunter2-correct-horse";
const TOKEN = "0123456789abcdef0123456789abcdef";
const local = { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] };
const session = { ml_sessions_browser_seen: true, ml_browser_token: TOKEN };
/** `journal`: a write of the delete journal rejects. `secrets`: a read of the secret settings rejects. */
const fails = { journal: false, secrets: false };
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        if (fails.secrets && "apiKey" in defaults) throw new Error("storage.sync unavailable");
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => {
        if (fails.journal && "ml_file_deletes" in o) throw new Error("quota");
        Object.assign(store, structuredClone(o));
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: { addListener() {} } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};

const runs = await import("../src/sw/sw-runs.ts");
const journal = await import("../src/sw/sw-file-deletes.ts");
const { deleteSessionFile, finishOpenFileDeletes, setFileDeleteStore } = await import("../src/sw/sw-files-manage.ts");
const { setSavedPayloadSource, savedOrHeldFiles, filesAttached } = await import("../src/sw/sw-python.ts");
const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");

const sessions = new IDBFactory();
const store = new SessionStore(indexedDbBackend(sessions), {
    flushMs: 60_000,
    payloadRead: async (h, p) => { assert.ok(await journal.fileDeletesReady()); return journal.withDeletes(h, p); },
});
await store.open();
setFileDeleteStore(store);
setSavedPayloadSource(async (h) => store.payload(h));
const values = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB });

const T = { timeout: 20000 };
/** An attached file of `hash`: two held rows, the bytes and the read document. */
async function attach(hash, n, name, text = `${hash} ${n} bytes`) {
    const data = await values.put(new Blob([text]), { format: "bytes", session: hash, held: true });
    const doc = await values.put(new Blob([`${text} read`]), { format: "paged", session: hash, held: true });
    return { id: fileId(hash, n), name, type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, turn: 1, data: data.key, doc: doc.key };
}
const payload = (runId, files) => ({ runId, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files });
/** A run this worker holds, with its stored snapshot. */
function hold(hash, files) {
    const p = payload(hash, files);
    runs.bgRuns.set(hash, { p, tabId: 1, messages: [] });
    local[`ml_bgrun_${hash}`] = structuredClone({ p, tabId: 1, messages: [], version: "1", ts: Date.now(), browser: TOKEN });
    return p;
}
const rowKeys = async () => (await values.rows()).map((r) => r.key);
const has = async (f) => { const keys = await rowKeys(); return [keys.includes(f.data), keys.includes(f.doc)]; };
const textOf = async (key) => (await values.get(key)).blob.text();
const listed = async (hash) => (await savedOrHeldFiles(hash)).map((f) => f.id);
const openFor = (hash) => (local.ml_file_deletes ?? []).filter((e) => e.session === hash).map((e) => e.record.id);
const noSend = { send: async () => assert.fail("nothing goes to the offscreen document for an attached file") };
const del = (hash, f, name = f.name) => deleteSessionFile(hash, `attached/${f.id}/${name}`, noSend);
const OK = { ok: { files: 1, folders: 0, hidden: 0 } };
const MISSING = { fail: "not-found", message: S.missing };
/** Run `body` with a live turn for `hash`, and answer what was queued for it. */
async function live(hash, body) {
    const queue = [];
    runs.runInboxes.set(hash, { tabId: 1, queue });
    try { await body(); return queue.map((i) => i.text); } finally { runs.runInboxes.delete(hash); }
}
const lineFor = (f, name = f.name) => `[files: the person deleted '/files/attached/${f.id}/${name}'.]`;

// --- the file goes, from every place ---

test("a held run: the file is on no list, its record is kept, its rows are gone, the other file stays and the journal is empty", T, async () => {
    const hash = "a0000001", a = await attach(hash, 1, "a.txt"), b = await attach(hash, 2, "b.txt");
    const p = hold(hash, [a, b]);
    assert.deepEqual(await del(hash, a), OK);
    assert.deepEqual(runs.attachedFilesOf(hash).map((f) => f.id), [b.id]);
    assert.deepEqual(p.deletedFiles.map((d) => [d.id, d.name, d.by]), [[a.id, "a.txt", "person"]]);
    assert.deepEqual(local[`ml_bgrun_${hash}`].p.files.map((f) => f.id), [b.id]);
    assert.deepEqual([await has(a), await has(b)], [[false, false], [true, true]]);
    assert.equal(await textOf(b.data), `${hash} 2 bytes`);
    assert.deepEqual(openFor(hash), []);
});

test("a chat known only from its saved session: a fresh store over the same database reads the record and no file", T, async () => {
    const hash = "a0000002", a = await attach(hash, 1, "a.txt"), b = await attach(hash, 2, "b.txt");
    store.putSummary({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory(hash, { kind: "agent", messages: [{ role: "user", content: "hi" }], payload: payload(hash, [a, b]) });
    await store.flush();
    assert.equal(runs.attachedFilesOf(hash), undefined);
    assert.deepEqual(await del(hash, a), OK);
    const read = await new SessionStore(indexedDbBackend(sessions), {}).payload(hash);
    assert.deepEqual(read.files.map((f) => f.id), [b.id]);
    assert.deepEqual(read.deletedFiles.map((d) => d.id), [a.id]);
    assert.deepEqual([await has(a), await has(b)], [[false, false], [true, true]]);
    assert.deepEqual(openFor(hash), []);
});

test("bytes that are another session's too: that session still reads them", T, async () => {
    const hash = "a0000003", other = "b0000003";
    const a = await attach(hash, 1, "a.txt", "the same bytes"), b = await attach(other, 1, "a.txt", "the same bytes");
    assert.equal(await values.claim(a.doc, other), true);
    hold(hash, [a]);
    hold(other, [b]);
    assert.deepEqual(await del(hash, a), OK);
    assert.equal((await rowKeys()).includes(a.data), false);
    assert.equal(await textOf(b.data), "the same bytes");
    assert.equal(await textOf(b.doc), "the same bytes read");
    assert.equal(await textOf(a.doc), "the same bytes read", "a row both held stays for the other");
    assert.deepEqual(await listed(other), [b.id]);
});

// --- what is not there ---

test("a wrong name, a handle nobody has and another session's handle are not-found, and nothing changes", T, async () => {
    const hash = "a0000004", other = "b0000004";
    const a = await attach(hash, 1, "a.txt"), b = await attach(other, 1, "a.txt");
    const p = hold(hash, [a]);
    hold(other, [b]);
    const lines = await live(hash, async () => {
        for (const path of [`attached/${a.id}/b.txt`, `attached/${a.id}/A.txt`, `attached/${fileId("c0000004", 1)}/a.txt`, `attached/${b.id}/a.txt`]) {
            assert.deepEqual(await deleteSessionFile(hash, path, noSend), MISSING, path);
        }
    });
    assert.deepEqual(lines, []);
    assert.deepEqual([p.files.map((f) => f.id), p.deletedFiles], [[a.id], undefined]);
    assert.deepEqual([await listed(hash), await listed(other)], [[a.id], [b.id]]);
    assert.deepEqual([await has(a), await has(b)], [[true, true], [true, true]]);
    assert.deepEqual([openFor(hash), openFor(other)], [[], []]);
});

test("a second delete of the same path is not-found", T, async () => {
    const hash = "a0000010", a = await attach(hash, 1, "a.txt");
    hold(hash, [a]);
    assert.deepEqual(await del(hash, a), OK);
    assert.deepEqual(await del(hash, a), MISSING);
});

test("two deletes of one path asked at once: one is ok, one is not-found, and the turn gets one line", T, async () => {
    const hash = "a0000011", a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    const lines = await live(hash, async () => {
        const answers = await Promise.all([del(hash, a), del(hash, a)]);
        assert.deepEqual(answers, [OK, MISSING]);
    });
    assert.deepEqual(lines, [lineFor(a)]);
    assert.equal(p.deletedFiles.length, 1);
});

// --- a name holding a secret ---

for (const [i, which] of ["shown", "stored"].entries()) {
    test(`a name holding a registered secret is deleted by the ${which} name, and the turn's line has the shown one`, T, async () => {
        const hash = `a000005${i}`, a = await attach(hash, 1, `k-${SECRET}.txt`);
        hold(hash, [a]);
        const shown = maskName(a.name, await sessionFakeForms(hash));
        assert.equal(shown, "k-[REDACTED:DB_PASS].txt");
        const lines = await live(hash, async () => assert.deepEqual(await del(hash, a, which === "shown" ? shown : a.name), OK));
        assert.deepEqual(lines, [lineFor(a, shown)]);
        assert.equal(lines[0].includes(SECRET), false);
        assert.deepEqual(await listed(hash), []);
    });
}

test("when the secrets' forms cannot be read, the stored name still deletes and the turn gets no line", T, async () => {
    const hash = "a0000052", a = await attach(hash, 1, `k-${SECRET}.txt`);
    hold(hash, [a]);
    fails.secrets = true;
    try {
        await assert.rejects(sessionFakeForms(hash));
        const lines = await live(hash, async () => {
            assert.deepEqual(await del(hash, a, "k-[REDACTED:DB_PASS].txt"), MISSING);
            assert.deepEqual(await del(hash, a), OK);
        });
        assert.deepEqual(lines, []);
    } finally { fails.secrets = false; }
    assert.deepEqual(await listed(hash), []);
});

// --- the live turn's line ---

test("a live turn gets exactly one line; with none live, none is queued or kept", T, async () => {
    const hash = "a0000006", a = await attach(hash, 1, "a.txt"), b = await attach(hash, 2, "b.txt");
    hold(hash, [a, b]);
    const lines = await live(hash, async () => assert.deepEqual(await del(hash, a), OK));
    assert.deepEqual(lines, [lineFor(a)]);
    assert.doesNotMatch(lines[0], /hidden/);
    assert.deepEqual(await del(hash, b), OK);
    assert.equal(runs.runInboxes.has(hash), false);
    assert.deepEqual(await live(hash, async () => {}), []);
});

test("a hidden file is deleted and counted as hidden, and the line does not say so", T, async () => {
    const hash = "a0000007", a = await attach(hash, 1, ".env");
    hold(hash, [a]);
    const lines = await live(hash, async () => assert.deepEqual(await del(hash, a), { ok: { files: 1, folders: 0, hidden: 1 } }));
    assert.deepEqual(lines, [lineFor(a)]);
    assert.doesNotMatch(lines[0], /hidden/);
    assert.deepEqual([await listed(hash), await has(a)], [[], [false, false]]);
});

// --- storage that fails ---

test("a journal write that fails: unavailable, the file still listed and readable, no line", T, async () => {
    const hash = "a0000008", a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    fails.journal = true;
    let lines;
    try {
        lines = await live(hash, async () => assert.deepEqual(await del(hash, a), { fail: "unavailable", message: S.unavailable }));
    } finally { fails.journal = false; }
    assert.deepEqual(lines, []);
    assert.deepEqual([await listed(hash), p.deletedFiles], [[a.id], undefined]);
    assert.equal(await textOf(a.data), `${hash} 1 bytes`);
    assert.deepEqual(openFor(hash), []);
});

test("bytes that cannot be released: still ok and on no list, the entry stays open, and the next worker start releases them", T, async () => {
    const hash = "a0000009", a = await attach(hash, 1, "a.txt");
    hold(hash, [a]);
    const real = ValueStore.prototype.releaseKeys;
    let failed = 0;
    ValueStore.prototype.releaseKeys = async function () { failed++; ValueStore.prototype.releaseKeys = real; throw new Error("idb"); };
    try { assert.deepEqual(await del(hash, a), OK); } finally { ValueStore.prototype.releaseKeys = real; }
    assert.equal(failed, 1);
    assert.deepEqual(await listed(hash), []);
    assert.deepEqual([openFor(hash), await has(a)], [[a.id], [true, true]]);
    await finishOpenFileDeletes();
    assert.deepEqual([openFor(hash), await has(a)], [[], [false, false]]);
});

// --- through the command ---

test("a name with a backslash in it is deleted through files.delete", T, async () => {
    const hash = "a0000011", a = await attach(hash, 1, "a\\b.txt");
    hold(hash, [a]);
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const run = createCommandHandler({ runtime: "local", index, deleteFile: (h, path) => deleteSessionFile(h, path, noSend) });
    assert.deepEqual(await run({ type: "files.delete", session: { runtime: "local", hash }, path: `attached/${a.id}/${a.name}` }), { ok: true, data: OK.ok });
    assert.deepEqual([await listed(hash), await has(a)], [[], [false, false]]);
});

// --- what the offscreen document is told of the deleted ones ---

test("FILES_ATTACHED carries the records of the deleted files, for a held run and a saved one; no key when there are none, and nobody else is told", T, async () => {
    const off = { id: undefined, url: "chrome-extension://x/offscreen.html" };
    const ask = async (h, sender = off) => filesAttached({ session: h }, sender);
    const held = "a0000091", saved = "a0000092";
    const a = await attach(held, 1, "a.txt"), b = await attach(held, 2, "b.txt"), c = await attach(saved, 1, "c.txt");
    hold(held, [a, b]);
    store.putSummary({ id: { runtime: "local", hash: saved }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory(saved, { kind: "agent", messages: [{ role: "user", content: "hi" }], payload: payload(saved, [c]) });
    await store.flush();
    assert.deepEqual(Object.keys(await ask(held)), ["files"]);
    assert.deepEqual(await del(held, a), OK);
    assert.deepEqual(await del(saved, c), OK);
    for (const [h, gone, left] of [[held, a, [b.id]], [saved, c, []]]) {
        const r = await ask(h);
        assert.deepEqual(r.files.map((f) => f.handle), left);
        assert.deepEqual(r.deleted.map((d) => [d.id, d.name, d.size, d.turn, d.by]), [[gone.id, gone.name, gone.bytes, 1, "person"]]);
    }
    assert.deepEqual(await ask(held, { id: "x", tab: { id: 1 }, url: "https://a.example/" }), { files: [] });
});

// --- a live run's copy in memory ---

test("from the moment the delete is recorded, a live run's copy in memory lists the file no more", T, async () => {
    const hash = "aa00aa17", a = await attach(hash, 1, "a.txt"), b = await attach(hash, 2, "b.txt");
    const p = hold(hash, [a, b]);
    const { files: shelf } = runs.sessionTokens(hash);
    const ids = () => ({ run: runs.attachedFilesOf(hash).map((f) => f.id), payload: p.files.map((f) => f.id), shelf: shelf.all().map((f) => f.id), gone: (runs.deletedFilesOf(hash) ?? []).map((d) => d.id), recorded: (p.deletedFiles ?? []).map((d) => d.id) });
    assert.deepEqual(ids(), { run: [a.id, b.id], payload: [a.id, b.id], shelf: [a.id, b.id], gone: [], recorded: [] });
    const area = chrome.storage.local, set = area.set;
    let landWrite, journalAsked, release;
    const written = new Promise((r) => { landWrite = r; }), asked = new Promise((r) => { journalAsked = r; }), later = new Promise((r) => { release = r; });
    let writes = 0;
    // The first write is the journal's, landed when the test says; every later one is held until the end.
    area.set = (o) => {
        if (!writes++) { assert.ok("ml_file_deletes" in o); Object.assign(local, structuredClone(o)); journalAsked(); return written; }
        return later.then(() => set(o));
    };
    try {
        const done = del(hash, a);
        await asked;
        assert.deepEqual(ids().run, [a.id, b.id], "nothing changes before the write lands");
        let at;
        // Registered after the journal's own wait on the write, so it runs straight after the journal's continuation.
        const observed = written.then(() => { at = ids(); });
        landWrite();
        await observed;
        assert.deepEqual(at, { run: [b.id], payload: [b.id], shelf: [b.id], gone: [a.id], recorded: [a.id] });
        release();
        assert.deepEqual(await done, OK);
    } finally { release(); area.set = set; }
});

// --- a run filed again after a tab did not take it ---

const offscreen = { url: "chrome-extension://x/offscreen.html" };
/** The offscreen document's `/files` reader of `hash`, over the worker's own FILES_ATTACHED answer and the value store. */
function pathReader(hash) {
    const source = { ...createFilesSource({ store: () => values, send: async (m) => structuredClone(await filesAttached(m, offscreen)) }), secretForms: async () => [] };
    const ch = new RangedReader({ source, hidden: () => false }).openChannel("files");
    ch.setSession(hash);
    return ch;
}
/**
 * `hash` held on tab 1 and a stand-in filed in its place on tab 2, as a resume that is asking a tab does. The earlier
 * snapshot is as stored with nothing deleted yet: no `deletedFiles`, and each file entry the pointer's fields alone.
 * `bytes.txt` is held as its bytes' row alone (`doc` names it too), `both.txt` with a stored-value form of its own.
 */
async function heldAside(hash) {
    const whole = (f) => ({ ...f, read: 0, chars: f.bytes, figures: [], scans: [] });
    const alone = await attach(hash, 1, "bytes.txt");
    await values.releaseKeys(hash, [alone.doc]);
    const bytes = whole({ ...alone, doc: alone.data });
    const both = whole(await attach(hash, 2, "both.txt")), kept = whole(await attach(hash, 3, "kept.txt"));
    assert.notEqual(both.doc, both.data);
    hold(hash, [bytes, both, kept]);
    const before = runs.bgRuns.get(hash);
    assert.equal("deletedFiles" in before.p, false);
    const filed = { ...before, p: structuredClone(before.p), tabId: 2 };
    runs.bgRuns.set(hash, filed);
    return { gone: [bytes, both], kept, before, filed };
}

/** The two places a run is filed again: each sets the snapshot aside, runs `meanwhile`, then files it. */
const WAYS = [
    ["putBackRun, as a resume's unfile calls it", "aa00aa18", async (hash, held, meanwhile) => {
        await meanwhile();
        runs.putBackRun(hash, held.before);
    }],
    ["the end of the last of two placements", "aa00aa19", async (hash, { before, filed }, meanwhile) => {
        const first = runs.beginPlacement(hash, 2), second = runs.beginPlacement(hash, 2);
        assert.ok(first.others());
        first.unheld(filed, before);
        first.end();
        assert.equal(runs.bgRuns.get(hash), filed, "the other placement still holds it");
        await meanwhile();
        second.end();
    }],
];

for (const [way, hash, fileAgain] of WAYS) {
    test(`a file deleted while the snapshot was aside is off the run filed again, and every read says so: ${way}`, T, async () => {
        const held = await heldAside(hash), { gone, kept, before } = held;
        await fileAgain(hash, held, async () => {
            for (const f of gone) assert.deepEqual(await del(hash, f), OK);
            assert.deepEqual(openFor(hash), [], "each delete landed and closed");
        });
        assert.equal(runs.bgRuns.get(hash), before, "the earlier snapshot is the run's again");
        const ids = gone.map((f) => f.id);
        assert.deepEqual([before.p.files.map((f) => f.id), before.p.deletedFiles.map((d) => d.id)], [[kept.id], ids]);
        assert.deepEqual(runs.attachedFilesOf(hash).map((f) => f.id), [kept.id]);
        assert.deepEqual(runs.deletedFilesOf(hash).map((d) => d.id), ids);
        assert.deepEqual(await listed(hash), [kept.id]);

        const { files: shelf } = runs.sessionTokens(hash), ch = pathReader(hash);
        const folders = (await ch.opendir("attached", { limit: 10 })).entries.map((e) => e.name);
        assert.deepEqual(folders, [kept.id]);
        const said = /was deleted at \d{4}-\d\d-\d\d \d\d:\d\d UTC by the person; its contents are gone\./;
        for (const f of gone) {
            for (const ref of [`@file:${f.id}`, `@file:"${f.name}"`]) {
                const r = shelf.resolve(ref);
                assert.equal(r.file, undefined, ref);
                assert.match(r.error, said, ref);
            }
            await assert.rejects(ch.open(`attached/${f.id}/${f.name}`), (e) => e.code === "ENOENT" && said.test(e.message), f.name);
            assert.deepEqual(await has(f), [false, false], f.name);
        }
        assert.equal(shelf.resolve(`@file:${kept.id}`).file.id, kept.id);
    });
}
