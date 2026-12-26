// files-delete-store.test.mjs — what a delete of an attached file does to each copy of a run: the saved session (session-store.ts), the stored snapshot and the worker's memory (sw-runs.ts), and the steps that carry an open entry to its end (sw-files-manage.ts).
// Spec: docs/spec/FILE_MANAGE.md, "The order of a delete". The journal alone is tests/files-delete-journal.test.mjs.

import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { deletedSaid, fileId } from "../src/pointers/file-pointer.ts";
import { createBackup } from "../src/backup/backup-run.ts";
import { resetStateRegistry } from "../src/state-registry.ts";

// The CommonJS build's factory and key range together (tests/session-store-upgrade.test.mjs).
const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
// The secret registry keeps its encryption key here and refuses an add without it: set BEFORE the registry is imported.
globalThis.indexedDB = new IDBFactory();

const A = fileId("aaaa0001", 1), B = fileId("aaaa0001", 2);
const WITH = { files: [A, B], gone: [] };
const WITHOUT = { files: [B], gone: [A] };
const rec = (id, over = {}) => ({ id, name: `secret-${id}.txt`, size: 3, turn: 1, at: 5, by: "person", ...over });
const file = (id) => ({ id, name: `secret-${id}.txt`, type: "text/plain", sha256: `h${id}`, bytes: 3, lines: 1, turn: 1, data: `v${id}`, doc: `v${id}` });
const entry = (session, id) => ({ session, record: rec(id), keys: [`v${id}`] });
const payload = (runId, ...ids) => ({ runId, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files: ids.map(file) });
const names = (p) => ({ files: (p.files ?? []).map((f) => f.id), gone: (p.deletedFiles ?? []).map((d) => d.id) });
const drop = (id) => (p) => ({ ...p, files: (p.files ?? []).filter((f) => f.id !== id), deletedFiles: [rec(id)] });

// The worker's browser: set up BEFORE sw-runs is imported, since it restores its runs at import. It holds one open delete
// and two snapshots carrying a file of the same id, for the restore row.
const TOKEN = "0123456789abcdef0123456789abcdef";
const local = {}, session = { ml_sessions_browser_seen: true, ml_browser_token: TOKEN };
/** `getGate(keys)` may return a promise that holds a read's answer, taken at the time of the call, until it resolves. */
const ctl = { getGate: null, sets: 0 };
const area = (store) => ({
    get: async (keys) => {
        const list = keys == null ? Object.keys(store) : typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        const got = structuredClone(Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])));
        const gate = store === local ? ctl.getGate?.(keys) : null;
        if (gate) await gate;
        return got;
    },
    set: async (o) => { if (store === local) ctl.sets++; Object.assign(store, structuredClone(o)); },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area({}), onChanged: { addListener() {} } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};
const snapshot = (runId, ...ids) => ({ p: payload(runId, ...ids), tabId: 7, messages: [{ role: "user", content: "hi" }], version: "1", ts: Date.now(), browser: TOKEN });
local.ml_file_deletes = [entry("hydrated", A)];
local.ml_bgrun_hydrated = snapshot("hydrated", A, B);
local.ml_bgrun_neighbour = snapshot("neighbour", A, B);

const runs = await import("../src/sw/sw-runs.ts");
const journal = await import("../src/sw/sw-file-deletes.ts");
const scrub = await import("../src/sw/sw-scrub.ts");
const registry = await import("../src/sw/sw-secret-registry.ts");
const manage = await import("../src/sw/sw-files-manage.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");

const gate = () => { let open; const p = new Promise((r) => { open = r; }); return { p, open }; };

// --- session store: a saved payload is rewritten ---

const summary = (hash, over = {}) => ({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: 1000, lastTs: 2000, pendingApprovals: 0, saved: true, task: "t", ...over });
const messages = [{ role: "user", content: "find it" }, { role: "assistant", content: "found" }];
const sub = { calls: 1, promptTokens: 10, completionTokens: 5 };
const nsDropped = { at: 9, reason: "reset", names: ["x"], total: 1 };
const history = (hash, over = {}) => ({ kind: "agent", messages, payload: payload(hash, A, B), sub, nsDropped, ...over });
const storeOver = (idb, opts = {}, wrap = (b) => b) => new SessionStore(wrap(indexedDbBackend(idb)), { flushMs: 60_000, ...opts });
/** A store holding one saved session, its history written. */
async function saved(hash, opts, wrap) {
    const idb = new IDBFactory(), store = storeOver(idb, opts, wrap);
    await store.open();
    store.putSummary(summary(hash));
    store.putHistory(hash, history(hash));
    await store.flush();
    return { idb, store };
}
const readFresh = (idb, hash) => storeOver(idb).history(hash);

test("rewritePayload changes the payload in runmeta and leaves messages, sub and nsDropped as they were", async () => {
    const { idb, store } = await saved("s1");
    const before = await readFresh(idb, "s1");
    assert.deepEqual(names(before.payload), WITH);
    await store.rewritePayload("s1", drop(A));
    const after = await readFresh(idb, "s1");
    assert.deepEqual(names(after.payload), WITHOUT);
    assert.deepEqual(after, { ...before, payload: drop(A)(before.payload) });
    assert.deepEqual([after.messages, after.sub, after.nsDropped], [messages, sub, nsDropped]);
});

test("a history queued and not yet written is changed too, and what is later flushed holds the change", async () => {
    const { idb, store } = await saved("s2");
    const newer = [...messages, { role: "user", content: "and then" }];
    store.putHistory("s2", history("s2", { messages: newer }));
    assert.equal(store.historyForm("s2").queued, true, "not yet written");
    await store.rewritePayload("s2", drop(A));
    assert.deepEqual(names((await store.history("s2")).payload), WITHOUT);
    await store.flush();
    assert.equal(store.historyForm("s2").queued, false);
    const after = await readFresh(idb, "s2");
    assert.deepEqual(after.messages, newer);
    assert.deepEqual(names(after.payload), WITHOUT);
});

const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
/** A version-1 database: the history a field of the session's row, which has no `form`. */
async function oldForm(hash) {
    const idb = new IDBFactory();
    const open = idb.open("ml-saved-sessions", 1);
    open.onupgradeneeded = () => { open.result.createObjectStore("sessions", { keyPath: "hash" }); open.result.createObjectStore("events"); };
    const db = await done(open);
    const tx = db.transaction(["sessions"], "readwrite");
    tx.objectStore("sessions").put({ hash, summary: summary(hash), lastTs: 2000, createdTs: 1000, bytes: 300, count: 0, history: history(hash) });
    await new Promise((res, rej) => { tx.oncomplete = res; tx.onerror = tx.onabort = () => rej(tx.error); });
    db.close();
    return idb;
}

test("a row of the old form is changed, and reads back changed from a fresh store", async () => {
    const idb = await oldForm("s3");
    const store = storeOver(idb);
    await store.open();
    assert.equal(store.historyForm("s3").form, 1);
    await store.rewritePayload("s3", drop(A));
    const after = await readFresh(idb, "s3");
    assert.deepEqual(names(after.payload), WITHOUT);
    assert.deepEqual([after.messages, after.sub, after.nsDropped], [messages, sub, nsDropped]);
});

test("a session the store does not hold: rewritePayload resolves and creates nothing", async () => {
    const { idb, store } = await saved("s4");
    await store.rewritePayload("nobody", () => assert.fail("there is no payload to change"));
    await store.flush();
    assert.equal(store.has("nobody"), false);
    const fresh = storeOver(idb);
    assert.deepEqual((await fresh.open()).map((r) => r.hash), ["s4"]);
    assert.equal(await indexedDbBackend(idb).runMeta("nobody"), null);
});

test("a backend write that fails: rewritePayload rejects, and the next write still works", async () => {
    let fail = true;
    const errors = [];
    const { idb, store } = await saved("s5", { onError: (e) => errors.push(e) }, (b) => ({ ...b, rewritePayload: async (h, next) => { if (fail) throw new Error("disk full"); return b.rewritePayload(h, next); } }));
    await assert.rejects(store.rewritePayload("s5", drop(A)), /disk full/);
    assert.equal(errors.length, 1);
    assert.deepEqual(names((await readFresh(idb, "s5")).payload), WITH);
    store.putHistory("s5", history("s5", { messages: [...messages, { role: "user", content: "more" }] }));
    await store.flush();
    assert.equal((await readFresh(idb, "s5")).messages.length, 3, "the flush chain is not broken");
    fail = false;
    await store.rewritePayload("s5", drop(A));
    assert.deepEqual(names((await readFresh(idb, "s5")).payload), WITHOUT);
});

// --- session store: every payload read goes through payloadRead ---

/** The three places a history is read from, each as a store that holds one and reads it with `payloadRead`. */
const PLACES = {
    queued: async (hash, opts) => {
        const { store } = await saved(hash, opts);
        store.putHistory(hash, history(hash));
        assert.equal(store.historyForm(hash).queued, true);
        return store;
    },
    stored: async (hash, opts) => {
        const { idb } = await saved(hash);
        const store = storeOver(idb, opts);
        await store.open();
        assert.deepEqual([store.historyForm(hash).queued, store.historyForm(hash).form], [false, 2]);
        return store;
    },
    "old-form": async (hash, opts) => {
        const store = storeOver(await oldForm(hash), opts);
        await store.open();
        assert.equal(store.historyForm(hash).form, 1);
        return store;
    },
};
const archiveOpts = (moved, extra = {}) => ({ now: () => 1_000_000_000, retainMs: () => (extra.on?.v ? 1000 : 0), archive: { enabled: () => extra.on?.v ?? false, move: async (row, events, h) => { moved.push(h); } } });

test("payloadRead is applied to history() and to the history handed to an archive move, wherever it is held", async () => {
    for (const [place, make] of Object.entries(PLACES)) {
        const hash = `r-${place}`, moved = [], on = { v: false }, asked = [];
        const store = await make(hash, { ...archiveOpts(moved, { on }), payloadRead: async (h, p) => { asked.push(h); return drop(A)(p); } });
        const read = await store.history(hash);
        assert.deepEqual(names(read.payload), WITHOUT, `history(), ${place}`);
        assert.deepEqual([read.messages, read.sub], [messages, sub], place);
        on.v = true;
        assert.deepEqual(await store.sweep(), [hash], place);
        assert.equal(moved.length, 1, place);
        assert.deepEqual(names(moved[0].payload), WITHOUT, `archive move, ${place}`);
        assert.deepEqual(asked, [hash, hash], place);
    }
});

test("a payloadRead that throws makes history() reject, and an archive move keeps the session", async () => {
    for (const [place, make] of Object.entries(PLACES)) {
        const hash = `t-${place}`, moved = [], on = { v: false }, outcomes = [];
        const store = await make(hash, { ...archiveOpts(moved, { on }), onEvicted: (e) => outcomes.push(e.outcome), payloadRead: async () => { throw new Error("journal unread"); } });
        await assert.rejects(store.history(hash), /journal unread/, place);
        on.v = true;
        assert.deepEqual(await store.sweep(), [], place);
        assert.deepEqual([moved.length, outcomes, store.has(hash)], [0, ["kept"], true], place);
    }
});

// --- the stored snapshot ---

const KEY = (runId) => `ml_bgrun_${runId}`;

test("dropFileFromSnapshot takes the file out of the stored snapshot and leaves every other field; with none it writes nothing", async () => {
    await runs.hydrationDone;
    local[KEY("snap")] = { ...snapshot("snap", A, B), tabId: 3, ts: 1234, version: "0.9", browser: "other" };
    const before = structuredClone(local[KEY("snap")]);
    await runs.dropFileFromSnapshot("snap", rec(A));
    const after = local[KEY("snap")];
    assert.deepEqual(names(after.p), WITHOUT);
    assert.deepEqual(after.p.deletedFiles, [rec(A)]);
    assert.deepEqual({ ...after, p: null }, { ...before, p: null });
    const sets = ctl.sets;
    await runs.dropFileFromSnapshot("no-snapshot", rec(A));
    assert.equal(ctl.sets, sets);
    assert.equal(KEY("no-snapshot") in local, false);
});

/** Hold the first read of `key` until released; `reading` resolves once that read has been made. */
function holdFirstRead(key) {
    const held = gate(), reading = gate();
    let first = true;
    ctl.getGate = (keys) => {
        if (!first || !Array.isArray(keys) || keys[0] !== key) return null;
        first = false;
        reading.open();
        return held.p;
    };
    return { reading: reading.p, release: () => { ctl.getGate = null; held.open(); } };
}

test("a newer snapshot stored while dropFileFromSnapshot is reading wins: it has the newer messages and no file", async () => {
    await runs.hydrationDone;
    local[KEY("race")] = snapshot("race", A, B);
    const h = holdFirstRead(KEY("race"));
    const dropping = runs.dropFileFromSnapshot("race", rec(A));
    await h.reading;
    const newer = [{ role: "user", content: "hi" }, { role: "assistant", content: "newer" }];
    await runs.persistRun("race", { p: payload("race", A, B), tabId: 7, messages: newer });
    assert.deepEqual(local[KEY("race")].messages, newer);
    h.release();
    await dropping;
    assert.deepEqual(local[KEY("race")].messages, newer);
    assert.deepEqual(names(local[KEY("race")].p), WITHOUT);
});

test("deleteRun while dropFileFromSnapshot is reading: no snapshot is brought back", async () => {
    await runs.hydrationDone;
    local[KEY("gone")] = snapshot("gone", A, B);
    const h = holdFirstRead(KEY("gone"));
    const dropping = runs.dropFileFromSnapshot("gone", rec(A));
    await h.reading;
    runs.deleteRun("gone");
    h.release();
    await dropping;
    assert.equal(KEY("gone") in local, false);
});

// --- the copies in memory ---

test("dropFileFromMemory changes the held payloads in place, and the live shelf answers the deleted sentence", async () => {
    await runs.hydrationDone;
    const live = payload("mem", A, B), held = payload("mem", A, B);
    runs.bgRuns.set("mem", { p: held, tabId: 1, messages: [] });
    runs.turnByRun.set("mem", () => ({ task: "t", images: 0, origin: null, startedTs: 0, origins: [], sheets: [], payload: live }));
    const shelf = runs.sessionTokens("mem").files;
    assert.equal(shelf.resolve(A).file.id, A);
    runs.dropFileFromMemory("mem", rec(A));
    assert.equal(runs.turnByRun.get("mem")().payload, live, "the same object");
    assert.equal(runs.bgRuns.get("mem").p, held, "the same object");
    assert.deepEqual([names(live), names(held)], [WITHOUT, WITHOUT]);
    await scrub.warmShownNames();
    assert.deepEqual(shelf.resolve(A), { error: deletedSaid(rec(A), rec(A).name), deleted: true });
    assert.deepEqual(shelf.resolve(`@file:${A}`), { error: deletedSaid(rec(A), rec(A).name), deleted: true });
    assert.equal(shelf.resolve(B).file.id, B);
    runs.bgRuns.delete("mem"); runs.turnByRun.delete("mem");
});

test("a run's deleted sentence masks a registered value in the file's name, and says the id alone while the values are being read", async () => {
    await runs.hydrationDone;
    const value = "hunter2-db-secret", name = `${value}.csv`;
    try {
        registry._setRegistryForTest([]);
        await scrub.warmShownNames();
        runs.bgRuns.set("masked", { p: { ...payload("masked", B), deletedFiles: [rec(A, { name })] }, tabId: 1, messages: [] });
        const shelf = runs.sessionTokens("masked").files;
        assert.ok(shelf.resolve(A).error.includes(name), "nothing is registered, so the name is said as it is");
        // Registered while the store is live: no sentence after it holds the value, not even the first.
        const done = await registry.secretRegistryOp({ op: "add", name: "DB_PASSWORD", value });
        assert.ok(done.data, JSON.stringify(done));
        const first = shelf.resolve(A).error;
        assert.ok(!first.includes(value), first);
        await scrub.warmShownNames();
        for (const ref of [A, `@file:${A}`, `@file:"${name}"`])
            assert.equal(shelf.resolve(ref).error, deletedSaid(rec(A), "[REDACTED:DB_PASSWORD].csv"), ref);
    } finally { runs.bgRuns.delete("masked"); registry._setRegistryForTest([]); }
});

// --- the restore at worker start ---

test("a restore with an open entry: the run lists no such file and has the record; another session's file of that id stays", async () => {
    await runs.hydrationDone;
    assert.deepEqual(names(runs.bgRuns.get("hydrated").p), WITHOUT);
    assert.deepEqual(runs.bgRuns.get("hydrated").p.deletedFiles, [rec(A)]);
    assert.deepEqual(names(runs.bgRuns.get("neighbour").p), WITH);
});

// --- carrying an entry to its end ---

/** A saved session and a snapshot for `runId`, and its delete written to the journal. */
async function openDelete(runId) {
    await runs.hydrationDone;
    const { idb, store } = await saved(runId);
    local[KEY(runId)] = snapshot(runId, A, B);
    const e = entry(runId, A);
    await journal.openFileDelete(e, () => {});
    return { idb, store, e };
}
const isOpen = (runId) => (local.ml_file_deletes ?? []).some((e) => e.session === runId);

test("finishFileDelete over a store that cannot write rejects with the entry open; run again it finishes, and a third time changes nothing", async () => {
    const { idb, store, e } = await openDelete("fin");
    manage.setFileDeleteStore({ rewritePayload: async () => { throw new Error("disk full"); } });
    await assert.rejects(manage.finishFileDelete(e), /disk full/);
    assert.equal(isOpen("fin"), true);
    assert.deepEqual(names((await readFresh(idb, "fin")).payload), WITH);

    manage.setFileDeleteStore(store);
    await manage.finishFileDelete(e);
    assert.equal(isOpen("fin"), false);
    assert.deepEqual(names(local[KEY("fin")].p), WITHOUT);
    const once = [structuredClone(local[KEY("fin")]), structuredClone(local.ml_file_deletes), await readFresh(idb, "fin")];
    assert.deepEqual(names(once[2].payload), WITHOUT);

    await manage.finishFileDelete(e);
    assert.deepEqual([local[KEY("fin")], local.ml_file_deletes, await readFresh(idb, "fin")], once);
    manage.setFileDeleteStore(null);
});

test("finishOpenFileDeletes records one files/delete-resumed event per entry, with the session and file id and never the name", async () => {
    const { store } = await openDelete("res");
    await journal.openFileDelete(entry("stuck", B), () => {});
    manage.setFileDeleteStore({ rewritePayload: (hash, next) => (hash === "stuck" ? Promise.reject(new Error("disk full")) : store.rewritePayload(hash, next)) });
    const open = journal.openFileDeletes();
    assert.ok(["res", "stuck"].every((s) => open.some((e) => e.session === s)));
    await manage.finishOpenFileDeletes();
    const events = (await housekeeping.all()).filter((ev) => ev.subsystem === "files");
    assert.deepEqual(events.map((ev) => [ev.kind, ev.key, ev.detail.file, ev.detail.outcome]),
        open.map((e) => ["delete-resumed", e.session, e.record.id, e.session === "stuck" ? "still-open" : "finished"]));
    const said = JSON.stringify(await housekeeping.all());
    for (const e of open) assert.equal(said.includes(e.record.name), false, e.record.name);
    assert.equal(said.includes("secret-"), false);
    assert.deepEqual(journal.openFileDeletes().map((e) => e.session), ["stuck"]);
    manage.setFileDeleteStore(null);
});

// --- the journal write and the copies in memory ---

test("the copies in memory follow a landed journal write before any other reader runs", async () => {
    await journal.fileDeletesReady();
    const area = chrome.storage.local, set = area.set, written = gate(), called = gate();
    area.set = (o) => { Object.assign(local, structuredClone(o)); called.open(); return written.p; };
    const e = entry("ordered", A), seen = [];
    let landed = false;
    try {
        const done = journal.openFileDelete(e, () => { landed = true; });
        await called.p;
        // Registered after the journal's own wait on the write, so it runs straight after the journal's continuation.
        const observed = written.p.then(() => seen.push([landed, journal.openFileDeletes().some((x) => x.session === "ordered")]));
        written.open();
        await Promise.all([observed, done]);
    } finally { area.set = set; }
    assert.deepEqual(seen, [[true, true]]);
    await journal.closeFileDelete(e);
});

// --- a backup taken while a delete is open ---

test("a backup taken while a delete is open carries the deletion record and not the file, and is not made when the journal cannot be read", async () => {
    resetStateRegistry();   // it refuses the second copy of the module: a journal no worker has read yet
    const fresh = await import("../src/sw/sw-file-deletes.ts?backup");
    // As sw-sessions.ts gives the store its `payloadRead`.
    const payloadRead = async (hash, p) => {
        if (!(await fresh.fileDeletesReady())) throw new Error("the unfinished file deletes could not be read");
        return fresh.withDeletes(hash, p);
    };
    const { store } = await saved("backup", { payloadRead });
    const calls = [], puts = [];
    const deps = {
        call: async (op, args) => { calls.push(op); if (op === "backupPut") puts.push(args.input); return op === "backupFinish" ? { size: 1, sessions: puts.length, form: "plain" } : true; },
        liveRows: () => store.open(), readEvents: (hash) => store.read(hash), readHistory: (hash) => store.history(hash),
        storage: async () => ({ sync: {}, local: {}, session: {} }), writer: { set: async () => {} },
    };
    const before = local.ml_file_deletes;
    local.ml_file_deletes = [entry("backup", A)];
    try {
        ctl.getGate = (keys) => ([keys].flat().includes("ml_file_deletes") ? Promise.reject(new Error("storage")) : null);
        await assert.rejects(createBackup(deps, { form: "plain" }), /unfinished file deletes could not be read/);
        assert.deepEqual([puts, calls], [[], ["backupBegin", "backupAbort"]]);

        ctl.getGate = null;
        await createBackup(deps, { form: "plain" });
        assert.equal(puts.length, 1);
        assert.deepEqual(names(puts[0].history.payload), WITHOUT);
        assert.deepEqual(puts[0].history.payload.deletedFiles, [rec(A)]);
        assert.deepEqual(puts[0].history.messages, messages);
    } finally { ctl.getGate = null; local.ml_file_deletes = before; }
});
