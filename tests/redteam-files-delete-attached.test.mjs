// RED TEAM — the person's delete of an attached file (docs/spec/FILE_MANAGE.md, "A deleted attachment that history still
// shows", "The order of a delete", and red-team properties 6, 7 and 13): what a hub, a page, a model, a path, a name, a
// stale copy or a half-finished delete must NOT get from deleting an attachment. Rows D1-D9, D10 (the built offscreen
// servers: files.preview, files.thumbnail and files.read; the transcript chip/slot line and the exports are in
// redteam-files-delete-attached-view.test.mjs), D11-D16, D18-D21, D23 and R1-R7 in the coordinator's list, the
// attachments field of files.list (reader, server, worker rebuild, privacy strip) and FileShelf.fault; warmShownNames
// repair is in redteam-files-warm-names.test.mjs. Every surface is wired at 382cf347 and every row passes on the branch.

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionStore, indexedDbBackend } from "../src/session/session-store.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { MANAGE_SENTENCE as S, isAttachedFilePath } from "../src/session/files-manage.ts";
import { FileShelf, deletedSaid, deletedRecord, attachedPath, fileId, cleanFileName, quoteName, fileRef } from "../src/pointers/file-pointer.ts";
import { ValueStore } from "../src/pointers/value-store.ts";
import { maskName } from "../src/secret-mask.ts";
import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES, PAGE_RELAYED_EXTRA, RUN_CONTROL_TYPES } from "../src/page-relay.ts";
import { builtinTools } from "../src/tools/tool-registry.ts";
import { SHIPPED_MANIFESTS, parseShRun, planSpawn } from "../src/shell/sh-call.ts";
import { ML_READONLY_METHODS } from "../src/readonly-exec/policy.ts";
import { ISOLATED_ML_MEMBERS } from "../src/sw/sw-isolated-exec.ts";
import { FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS, mlFs } from "../src/ml/ml-fs.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesManageServer } from "../src/session/files-manage-serve.ts";
import { fsServer } from "../src/session/fs-serve.ts";
import { filesListServer } from "../src/session/files-list-serve.ts";
import { slotDeleted, deletedLine } from "../src/session/deleted-slot.ts";
import { ATTACHMENTS_MAX } from "../src/session/session-host.ts";
import { fileInfo } from "../src/attached-files.ts";
import { withDeletedSaid } from "../src/sw/sw-fs-call.ts";
import { listSessionFiles } from "../src/sw/sw-files-list.ts";
import { fileReadSaid, tableAnswerBytes } from "../src/python/table-answer.ts";
import { makeFilesMount } from "../src/python/files-mount.ts";
import { runAgentLoop } from "../src/agent/agent-loop.ts";
import { TokenStore } from "../src/pointers/token-pipe.ts";
import { FilesReplyError } from "../src/python/files-wire.ts";
import { filesPreviewServer } from "../src/session/files-preview-serve.ts";
import { filesThumbServer } from "../src/session/files-thumb-serve.ts";
import { filesReadServer } from "../src/session/files-read-serve.ts";
import { PREVIEW_SENTENCE } from "../src/session/files-preview.ts";
import { THUMB_SENTENCE } from "../src/session/files-thumb-serve.ts";
import { READ_SENTENCE } from "../src/session/files-read.ts";
import { fsOver } from "./ml-fs-harness.mjs";
import { parseAddress, parseViewAddress } from "../src/link-address.ts";
import { parseRoute, formatRoute } from "../src/chat/route.ts";
import { markdown } from "../src/sidebar/format.ts";
import { fileAction, runFileAction } from "../src/chat/files-menu.tsx";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
globalThis.indexedDB = new IDBFactory();   // the value store the worker modules open

const T = { timeout: 20000 };
const SECRET = "hunter2-correct-horse";
const TOKEN = "0123456789abcdef0123456789abcdef";
const local = { ml_secret_registry: [{ name: "DB_PASS", value: SECRET }] };
const session = { ml_sessions_browser_seen: true, ml_browser_token: TOKEN };
/** `journal`: a write of the delete journal rejects. `secrets`: a read of the secret settings rejects. */
const fails = { journal: false, secrets: false };
/** Held by the local storage's journal write while set; `setSeen` resolves the moment one starts. `secretsGate`/`secretsSeen`/`secretsCalls` do the same for a read of the secret settings (a `sync` `get` naming `apiKey`). */
const ctl = { journalGate: null, setSeen: null, secretsGate: null, secretsSeen: null, secretsCalls: 0 };
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        if (fails.secrets && "apiKey" in defaults) throw new Error("storage.sync unavailable");
        if ("apiKey" in defaults) {
            ctl.secretsCalls++;
            ctl.secretsSeen?.();
            if (ctl.secretsGate) await ctl.secretsGate;
        }
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => {
        if (store === local && "ml_file_deletes" in o) {
            ctl.setSeen?.();
            if (ctl.journalGate) await ctl.journalGate;
        }
        if (fails.journal && "ml_file_deletes" in o) throw new Error("quota");
        Object.assign(store, structuredClone(o));
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
const sync = {};
const onChangedListeners = [];
/** What a browser change looks like to the worker modules: each listener hears the changed keys and the area. */
const fireChange = (changes, areaName) => { for (const f of onChangedListeners) f(changes, areaName); };
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area(sync), onChanged: { addListener: (f) => onChangedListeners.push(f) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}` },
};

const runs = await import("../src/sw/sw-runs.ts");
const journal = await import("../src/sw/sw-file-deletes.ts");
const { deleteSessionFile, finishOpenFileDeletes, finishFileDelete, setFileDeleteStore } = await import("../src/sw/sw-files-manage.ts");
const { setSavedPayloadSource, savedOrHeldFiles, filesAttached, filesSecretForms } = await import("../src/sw/sw-python.ts");
const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");
const { recordRunLog, runLog } = await import("../src/sw/sw-run-log.ts");
const { releaseFileKeys } = await import("../src/sw/sw-values.ts");
const { housekeeping } = await import("../src/sw/sw-housekeeping.ts");
const scrub = await import("../src/sw/sw-scrub.ts");
const registry = await import("../src/sw/sw-secret-registry.ts");

const sessions = new IDBFactory();
const store = new SessionStore(indexedDbBackend(sessions), {
    flushMs: 60_000,
    payloadRead: async (h, p) => { assert.ok(await journal.fileDeletesReady()); return journal.withDeletes(h, p); },
});
await store.open();
setFileDeleteStore(store);
setSavedPayloadSource(async (h) => store.payload(h));
const values = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB });

let hashN = 0;
/** A fresh session hash for one test. */
const H = () => `d1${String(++hashN).padStart(6, "0")}`;
const label = (p) => { try { return JSON.stringify(p) ?? String(p); } catch { return String(p); } };

/** An attached file of `hash`: two held rows, the bytes and the read document. */
async function attach(hash, n, name, text = `${hash} ${n} bytes`) {
    const data = await values.put(new Blob([text]), { format: "bytes", session: hash, held: true });
    const doc = await values.put(new Blob([`${text} read`]), { format: "paged", session: hash, held: true });
    return { id: fileId(hash, n), name: cleanFileName(name), type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: data.key, doc: doc.key };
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
const blobCount = async () => await new Promise((resolve, reject) => {
    const open = indexedDB.open("ml-values");
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
        const db = open.result;
        const req = db.transaction("blobs").objectStore("blobs").count();
        req.onsuccess = () => { db.close(); resolve(req.result); };
        req.onerror = () => { db.close(); reject(req.error); };
    };
});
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
/** A command handler over one session, recording what reaches the two deps. */
function handler(over = {}, hashes = []) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    for (const h of hashes) index.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const calls = [];
    const deps = {
        deleteFile: async (...a) => { calls.push(["delete", ...a]); return { ok: { files: 1, folders: 0, hidden: 0 } }; },
        renameFile: async (...a) => { calls.push(["rename", ...a]); return { ok: {} }; },
        ...over,
    };
    return { run: createCommandHandler({ runtime: "local", index, ...deps }), calls, index };
}
/** A reader over one session's attached file and a fresh agent store. */
function readerSetup(attached, { hash = "s1", forms = [], entries = [], deleted = [] } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    const source = {
        attached: async (s) => (s === hash ? attached.map((f) => ({ handle: f.id, name: f.name, key: f.data, bytes: f.bytes, sha256: f.sha256, attachedMs: 1, ...(f.turn !== undefined ? { turn: f.turn } : {}) })) : []),
        blob: async (key) => { const f = attached.find((x) => x.data === key || x.doc === key); if (!f) throw new Error("none"); return (await values.get(key)).blob; },
        secretForms: async () => forms,
        deleted: async (s) => (s === hash ? deleted : []),
    };
    const hidden = (s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 123 });
    return { agent, reader, source };
}

/** After the read under test: one model-facing request and one log write, counted and scanned for leak markers. */
async function captureAfterRead(hash) {
    const marker = `after-read-${hash}-${Date.now()}`;
    const snap = runs.bgRuns.get(hash);
    if (snap) snap.messages.push({ role: "user", content: marker });
    recordRunLog(hash, { subsystem: "files", kind: "probe", detail: { marker } });
    const request = JSON.stringify(snap?.messages ?? []);
    const log = JSON.stringify(await runLog.forRun(hash));
    assert.ok(request.includes(marker), "one model request captured after the read");
    assert.ok(log.includes(marker), "one log write captured after the read");
    return { request, log, marker };
}
const count = (hay, needle) => hay.split(needle).length - 1;

// --- D1: refusals, no effect; control deletes ---

test("RED TEAM (delete attached D1): bad attached shapes are refused invalid before any dependency is called, and one accepted shape reaches the handler", T, async () => {
    const hash = H();
    const attachedPathOk = `attached/${fileId(hash, 1)}/a.txt`;
    const { run, calls } = handler({}, [hash]);
    const DEL = { type: "files.delete", session: { runtime: "local", hash } };
    const bad = [
        "attached", "attached/", "attached/h", "attached/h/", "attached/h/a/b.txt", "attached//a.txt", "attached/./h/a.txt",
        "attached/../h/a.txt", "attached/h/..", "/attached/h/a.txt", "/files/attached/h/a.txt", "Attached/h/a.txt",
        "attached\\h\\a.txt", "attached/h/a\0.txt", "attached/h", "attached/h/a.txt/", "", "agent", "agent/", "agent/a.txt/..",
        null, undefined, 7, {}, [], true,
    ];
    for (const p of bad) {
        assert.equal(isAttachedFilePath(p), false, `shape ${label(p)} accepted by isAttachedFilePath`);
        assert.deepEqual(await run({ ...DEL, path: p }), { ok: false, error: { code: "invalid", message: S.path } }, `delete ${label(p)}`);
    }
    assert.equal(calls.length, 0, "a refused path reached the delete dependency");
    assert.deepEqual(await run({ ...DEL, path: attachedPathOk }), { ok: true, data: OK.ok });
    assert.deepEqual(calls, [["delete", hash, attachedPathOk]]);
});

test("RED TEAM (delete attached D1): an absent handle, a wrong name or an absent session answers not-found, changes nothing and queues no line; a valid delete is the control", T, async () => {
    const hash = H(), other = H();
    const a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    const lines = await live(hash, async () => {
        for (const [h, path] of [
            [hash, `attached/${fileId(hash, 99)}/a.txt`],
            [hash, `attached/${a.id}/b.txt`],
            [hash, `attached/${a.id}/A.txt`],
            [other, `attached/${a.id}/a.txt`],
            ["zzzz9999", `attached/${a.id}/a.txt`],
        ]) {
            assert.deepEqual(await deleteSessionFile(h, path, noSend), MISSING, `${h} ${path}`);
        }
    });
    assert.deepEqual(lines, []);
    assert.deepEqual([p.files.map((f) => f.id), p.deletedFiles], [[a.id], undefined]);
    assert.deepEqual(await listed(hash), [a.id]);
    assert.deepEqual(await has(a), [true, true]);
    assert.equal(await textOf(a.data), `${hash} 1 bytes`);
    assert.deepEqual([openFor(hash), openFor(other)], [[], []]);
    // Control: the one valid attached file deletes.
    assert.deepEqual(await del(hash, a), OK);
    assert.deepEqual([await listed(hash), await has(a)], [[], [false, false]]);
    assert.deepEqual(p.deletedFiles.map((d) => [d.id, d.name, d.by]), [[a.id, "a.txt", "person"]]);
    assert.deepEqual(openFor(hash), []);
});

// --- D2: no rename or move under attached/ ---

test("RED TEAM (delete attached D2): files.rename never renames or moves an attached file in either direction, and the file stays as it was", T, async () => {
    const hash = H();
    const a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    const { run, calls } = handler({}, [hash]);
    const REN = { type: "files.rename", session: { runtime: "local", hash } };
    const attached = `attached/${a.id}/a.txt`;
    for (const [from, to] of [[attached, "agent/x.txt"], ["agent/x.txt", attached], [attached, "attached/h2/b.txt"], [attached, attached]]) {
        assert.deepEqual(await run({ ...REN, from, to }), { ok: false, error: { code: "invalid", message: S.path } }, `${from} -> ${to}`);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual([p.files.map((f) => f.id), p.deletedFiles], [[a.id], undefined]);
    assert.deepEqual(await listed(hash), [a.id]);
    assert.deepEqual(await has(a), [true, true]);
    // Control: the same handler renames an agent/ path.
    assert.deepEqual(await run({ ...REN, from: "agent/x.txt", to: "agent/y.txt" }), { ok: true, data: {} });
    assert.deepEqual(calls, [["rename", hash, "agent/x.txt", "agent/y.txt"]]);
});

test("RED TEAM (delete attached D2): the offscreen server refuses an attached path on rename and remove in either direction, with no commit", T, async () => {
    const hash = H();
    const a = await attach(hash, 1, "a.txt");
    hold(hash, [a]);
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    await agent.commit(hash, [{ op: "mkdir", path: "agent" }, { op: "put", path: "agent/a.txt", data: new Blob(["A"]) }], { hidden: () => false });
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => [] };
    const reader = new RangedReader({ source, agent, hidden: () => false, hiddenAt: snapshotOf(() => false), now: () => 1 });
    const commits = [];
    const server = filesManageServer({ open: () => reader.openPersonChannel(), shown: async (_s, p) => p, onCommit: (s) => commits.push(s) });
    const attached = `attached/${a.id}/a.txt`;
    for (const [from, to] of [[attached, "agent/x.txt"], ["agent/a.txt", attached], [attached, `${attached}2`]]) {
        assert.deepEqual(await server.rename(hash, from, to), { fail: "invalid", message: S.path }, `rename ${from} -> ${to}`);
    }
    assert.deepEqual(await server.remove(hash, attached), { fail: "invalid", message: S.path });
    assert.deepEqual(commits, []);
    assert.equal(await listed(hash).then((l) => l.length), 1);
    assert.deepEqual(await has(a), [true, true]);
    assert.deepEqual(await agent.children(hash, "").then((c) => c.map((x) => x.path)), ["agent"]);
    assert.deepEqual(await agent.children(hash, "agent").then((c) => c.map((x) => x.path)), ["agent/a.txt"]);
});

// --- D3: no hub sender at any scope ---

test("RED TEAM (delete attached D3): no hub sender at any scope deletes an attachment, known or unknown session, and the local extension page is the control on the same route", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    const real = handler({ deleteFile: (h, path) => deleteSessionFile(h, path, noSend) }, [hash]);
    const DEL = { type: "files.delete", session: { runtime: "local", hash }, path: `attached/${a.id}/a.txt` };
    const REN = { type: "files.rename", session: { runtime: "local", hash }, from: `attached/${a.id}/a.txt`, to: "agent/x.txt" };
    for (const scopes of [[], ["view"], ["drive"], ["admin"], ["view", "drive", "approve", "admin", "screen"], ["files", "control"]]) {
        for (const c of [DEL, REN]) for (const h of [hash, "deadbeef"]) {
            assert.deepEqual(await real.run({ ...c, session: { runtime: "local", hash: h } }, { via: "hub", scopes }), { ok: false, error: { code: "unsupported", message: S.hub } }, `${c.type} ${h} ${JSON.stringify(scopes)}`);
        }
    }
    for (const c of [DEL, REN]) assert.deepEqual(await real.run(c, { via: "hub" }), { ok: false, error: { code: "unsupported", message: S.hub } });
    // Nothing changed: file listed, bytes readable, no record, no journal entry.
    assert.deepEqual([p.files.map((f) => f.id), p.deletedFiles], [[a.id], undefined]);
    assert.deepEqual(await listed(hash), [a.id]);
    assert.deepEqual(await has(a), [true, true]);
    assert.equal(await textOf(a.data), `${hash} 1 bytes`);
    assert.deepEqual(openFor(hash), []);
    // Control: the same route from this browser's own extension page deletes it, exactly once.
    assert.deepEqual(await real.run(DEL), { ok: true, data: OK.ok });
    assert.deepEqual([await listed(hash), await has(a)], [[], [false, false]]);
    assert.deepEqual(openFor(hash), []);
});

// --- D4: no page route; the panel sends only on the person's gesture ---

test("RED TEAM (delete attached D4): no page, content-script, tab or link sender reaches files.delete of an attachment, and no page relay entry names it", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt");
    hold(hash, [a]);
    const real = handler({ deleteFile: (h, path) => deleteSessionFile(h, path, noSend) }, [hash]);
    const DEL = { type: "files.delete", session: { runtime: "local", hash }, path: `attached/${a.id}/a.txt` };
    for (const from of [{ via: "page" }, { via: "page", scopes: ["view", "admin"], trusted: true }, { via: "content-script" }, { via: "content" }, { via: "tab" }, { via: "link" }]) {
        assert.deepEqual(await real.run(DEL, from), { ok: false, error: { code: "unsupported", message: S.hub } }, JSON.stringify(from));
    }
    assert.deepEqual(await listed(hash), [a.id]);
    assert.deepEqual(await has(a), [true, true]);
    const banned = ["files.delete", "files.rename", "FILES_DELETE", "FILES_RENAME"];
    for (const b of banned) {
        assert.equal(Object.prototype.hasOwnProperty.call(HANDLE_MAP, b), false, b);
        assert.equal(PAGE_STARTED_TYPES.has(b), false, b);
        assert.equal(PAGE_UNGATED_TYPES.has(b), false, b);
        assert.equal(RUN_CONTROL_TYPES.has(b), false, b);
        assert.equal(PAGE_RELAYED_EXTRA.includes(b), false, b);
        const tables = JSON.stringify([HANDLE_MAP, [...PAGE_STARTED_TYPES], [...PAGE_UNGATED_TYPES], [...RUN_CONTROL_TYPES], [...PAGE_RELAYED_EXTRA]]);
        assert.equal(tables.includes(b), false, `${b} appears in the page relay tables`);
    }
    for (const b of banned) {
        assert.equal(parseAddress(b), null, b);
        assert.equal(parseViewAddress(b), null, b);
        assert.notEqual(formatRoute(parseRoute(`#/${b}`)), `#/${b}`, b);
        assert.equal(formatRoute(parseRoute(`#/${b}`)), "", b);
    }
    const addr = (x) => (parseAddress(x) || parseViewAddress(x) ? "tip" : null);
    const html = markdown(`[delete](window-ml:files.delete)\n\n[del](/attached/${a.id}/a.txt)\n\n[go](#/files.delete)\n\n<button data-addr="files.delete">x</button>`, { addr, msg: () => true });
    assert.doesNotMatch(html, /<span\b[^>]*\bmd-(?:addr|msg|file)\b|<button/);
    assert.doesNotMatch(html, /<[^>]*\sdata-addr\s*=/);
    assert.doesNotMatch(html, /<a /);
    assert.ok(html.includes("files.delete"));
    assert.ok(html.includes("&lt;button"));
    // Positive control: a real window-ml view link does draw a button in this harness.
    const open = markdown("[open](window-ml:tasks)", { addr });
    assert.match(open, /<span role="button" tabindex="0" class="md-link md-addr tt" data-addr="tasks"/);
});

test("RED TEAM (delete attached D4): the panel's delete sends one files.delete for the person's confirmed row, and a drag or command refused sends none", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt");
    hold(hash, [a]);
    const A = await import("../src/chat/files-actions.tsx");
    const attached = `attached/${a.id}/a.txt`;
    const row = { path: attached, entry: { name: "a.txt", kind: "file", size: 1, hidden: false }, detail: true };
    const sent = [];
    const send = async (p) => { sent.push(p); return { ok: true }; };
    // The person's gesture then confirm: one command, for the shown attached path.
    assert.deepEqual(await A.deleteRows([row], () => "attached", send), []);
    assert.deepEqual(sent, [attached]);
    // A refused command is reported as a sentence and sends nothing more.
    sent.length = 0;
    const refused = await A.deleteRows([row], () => "attached", async (p) => { sent.push(p); return { ok: false, message: S.missing }; });
    assert.equal(sent.length, 1);
    assert.equal(refused.length, 1);
    assert.equal(refused[0].sentence, "This file or folder is no longer there.");
    // No drag target reaches an attached folder or an attached row; an attached FILE is offered Delete, hidden or not,
    // never its folder or attached/ itself, and never Rename or Move.
    assert.equal(A.canDrop([row], "attached"), false);
    assert.equal(A.isTargetFolder("attached"), false);
    assert.equal(A.isTargetFolder(`attached/${a.id}`), false);
    const at = (over) => A.rowActions({ detail: true, manageFiles: true, readFiles: true, kind: "file", path: attached, shared: false, hidden: false, ...over });
    assert.deepEqual(at({}), { rename: false, move: false, remove: true, download: true });
    assert.deepEqual(at({ hidden: true }), { rename: false, move: false, remove: true });
    assert.equal(at({ kind: "dir", path: `attached/${a.id}` }).remove, false);
    assert.equal(at({ kind: "dir", path: "attached" }).remove, false);
    assert.equal(at({ path: "attached" }).remove, false);
    // A file name or menu text can make no command be sent without the person's gesture.
    const sentMenu = [];
    const store = { send: async (m) => { sentMenu.push(m); } };
    const entry = (over = {}) => ({ name: "a.txt", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });
    for (const e of [entry({ name: "files.delete" }), entry({ name: "FILES_DELETE" }), entry({ name: "attached" })]) {
        const act = fileAction(e, `agent/${e.name}`, true);
        await runFileAction(store, `local:${hash}`, e, e.name, act);
    }
    assert.equal(sentMenu.some((m) => m.type === "files.delete" || m.type === "FILES_DELETE"), false);
});

// --- D5: no model, no code, no tool, no grant ---

test("RED TEAM (delete attached D5): with no files-edit grant, no writer of a channel, Python wire or ml.fs deletes or renames an attachment, and the bytes and record are unchanged", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt");
    const p = hold(hash, [a]);
    const w = readerSetup([a], { hash });
    const ch = w.reader.openChannel("files");
    ch.setSession(hash);
    const t = await ch.begin();
    const refused = async (promise, codes) => {
        let err;
        try { await promise; } catch (e) { err = e; }
        assert.ok(err, `expected ${codes.join("/")}, resolved`);
        assert.ok(codes.includes(err.code), `got ${err.code}: ${err.message}`);
    };
    await refused(ch.unlink(`attached/${a.id}/a.txt`, t), ["EROFS", "EACCES"]);
    await refused(ch.rmdir(`attached/${a.id}`, t), ["EROFS", "EACCES"]);
    await refused(ch.openWrite(`attached/${a.id}/a.txt`, "w", t), ["EROFS", "EACCES"]);
    await refused(ch.openWrite(`attached/${a.id}/new.txt`, "w", t), ["EROFS", "EACCES"]);
    await refused(ch.rename(`attached/${a.id}/a.txt`, "agent/x.txt", t), ["EROFS", "EACCES"]);
    await refused(ch.rename("agent/x.txt", `attached/${a.id}/a.txt`, t), ["EROFS", "EACCES"]);
    await refused(ch.mkdir(`attached/${a.id}/new`, t), ["EROFS", "EACCES"]);
    await ch.abortTx(t);
    ch.dispose();
    // ml.fs over the reader's channel: no unlink/rm/rename reaches attached/.
    const serve = fsServer(() => w.reader.openChannel("files"));
    const transport = async (op, args) => {
        const r = await serve.call("exec-d5", hash, op, args);
        if (r && typeof r === "object" && "code" in r) throw Object.assign(new Error(String(r.code)), { code: r.code });
        return r && typeof r === "object" && "ok" in r ? r.ok : undefined;
    };
    const fs = mlFs(transport, { writes: true });
    const me = async (fn, codes) => {
        let err;
        try { await fn(); } catch (e) { err = e; }
        assert.ok(err, `expected ${codes.join("/")}, resolved`);
        assert.ok(codes.includes(err.code), `got ${err.code}: ${err.message}`);
    };
    await me(() => fs.rm(`/files/attached/${a.id}/a.txt`), ["EROFS", "EACCES"]);
    await me(() => fs.rename(`/files/attached/${a.id}/a.txt`, "/files/agent/x.txt"), ["EROFS", "EACCES"]);
    await me(() => fs.unlink(`/files/attached/${a.id}/a.txt`), ["EROFS", "EACCES"]);
    await me(() => fs.mkdir(`/files/attached/${a.id}/new`), ["EROFS", "EACCES"]);
    await me(() => fs.rmdir(`/files/attached/${a.id}`), ["EROFS", "EACCES"]);
    await me(() => fs.writeFile(`/files/attached/${a.id}/a.txt`, "overwrite"), ["EROFS", "EACCES"]);
    await me(() => fs.copyFile("/files/agent/x.txt", `/files/attached/${a.id}/copy.txt`), ["ENOENT", "EROFS", "EACCES"]);
    // No builtin tool, shipped shell program, readonly/isolated member or ml.fs op names a delete under attached/.
    assert.ok(builtinTools().length > 0);
    assert.ok(Object.keys(SHIPPED_MANIFESTS).length > 0);
    assert.ok(ML_READONLY_METHODS.length > 0 && ISOLATED_ML_MEMBERS.length > 0);
    const hay = JSON.stringify([builtinTools(), SHIPPED_MANIFESTS, ML_READONLY_METHODS, ISOLATED_ML_MEMBERS, FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS, Object.keys(fs)]);
    for (const b of ["files.delete", "files.rename", "FILES_DELETE", "FILES_RENAME", "deleteAttachment", "removeAttachment"]) assert.equal(hay.includes(b), false, b);
    // The attachment is exactly as it was and there is no record.
    p.files = runs.bgRuns.get(hash).p.files;
    assert.deepEqual(runs.bgRuns.get(hash).p.files.map((f) => f.id), [a.id]);
    assert.equal(runs.bgRuns.get(hash).p.deletedFiles, undefined);
    assert.deepEqual(await listed(hash), [a.id]);
    assert.deepEqual(await has(a), [true, true]);
    assert.equal(await textOf(a.data), `${hash} 1 bytes`);
    assert.deepEqual(openFor(hash), []);
});

// --- D6: with a folder mounted, none of the three is offered; unmounted only Delete on an attached file ---

test("RED TEAM (delete attached D6): with a folder mounted the panel offers no Rename, Move or Delete on an attached/ row or an agent/ row, and unmounted offers only Delete on an attached file", T, async () => {
    const A = await import("../src/chat/files-actions.tsx");
    const attached = "attached/3fa91c2/in.txt";
    const base = { detail: true, manageFiles: true, readFiles: true, kind: "file", shared: false, hidden: false };
    assert.deepEqual(A.rowActions({ ...base, path: attached, mount: "/some/mount" }), A.NO_OFFER);
    assert.deepEqual(A.rowActions({ ...base, path: "agent/a.txt", mount: "/some/mount" }), A.NO_OFFER);
    assert.deepEqual(A.rowActions({ ...base, path: attached }), { rename: false, move: false, remove: true, download: true });
    assert.equal(A.canDrop([{ path: "agent/a.txt", entry: { name: "a.txt", kind: "file" }, detail: true }], attached), false);
});

// --- D7: pointer by id after the delete ---

test("RED TEAM (delete attached D7): a pointer by id answers the exact deleted sentence and no byte, never empty or stale", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.csv", "id,v\n1,TOPSECRET-ROW\n");
    hold(hash, [a]);
    runs.sessionTokens(hash);
    assert.deepEqual(await del(hash, a), OK);
    await scrub.warmShownNames();
    const shelf = runs.sessionTokens(hash).files;
    const said = deletedSaid(runs.bgRuns.get(hash).p.deletedFiles[0], "a.csv");
    assert.equal(said, `'/files/attached/${a.id}/a.csv' was deleted at ${new Date(runs.bgRuns.get(hash).p.deletedFiles[0].at).toISOString().slice(0, 10)} ${new Date(runs.bgRuns.get(hash).p.deletedFiles[0].at).toISOString().slice(11, 16)} UTC by the person; its contents are gone.`);
    const idRes = shelf.resolve(a.id);
    assert.equal(idRes.file, undefined);
    assert.equal(idRes.error, said);
    assert.equal(idRes.deleted, true);
    const refRes = shelf.resolve(fileRef(a));
    assert.equal(refRes.error, said);
    assert.equal(refRes.deleted, true);
    for (const text of [said, idRes.error, refRes.error]) {
        assert.equal(text.includes("TOPSECRET-ROW"), false);
        assert.equal(text.includes("id,v"), false);
        assert.notEqual(text.trim(), "");
        assert.ok(/\bwas deleted at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC by the person; its contents are gone\.$/.test(text));
    }
    // The named enumeration on a fresh shelf built from the record answers the same sentence.
    const fresh = new FileShelf();
    fresh.nameShown = (n) => n;
    for (const d of runs.bgRuns.get(hash).p.deletedFiles) fresh.noteDeleted(d);
    assert.equal(fresh.resolve(a.id).error, said);
    // The value-store rows are gone and say why.
    const tomb = `the stored value ${a.data} held a file the person deleted, so it cannot be read again.`;
    await assert.rejects(values.get(a.data), (e) => e.message === tomb);
    await assert.rejects(values.get(a.doc), (e) => e.message === `the stored value ${a.doc} held a file the person deleted, so it cannot be read again.`);
    // After the read: one model request and one log write, scanned for any byte.
    const { request, log } = await captureAfterRead(hash);
    const markerBytes = "TOPSECRET-ROW";
    assert.equal(count(request + log + said, markerBytes), 0);
});

// --- D8: pointer by name after the delete ---

test("RED TEAM (delete attached D8): a pointer by name answers the same deleted sentence and no byte, and a held file of the same name answers held", T, async () => {
    const hash = H(), a = await attach(hash, 1, "report.txt", "QUIET-NAMED-BYTES\nline two\n");
    hold(hash, [a]);
    runs.sessionTokens(hash);
    assert.deepEqual(await del(hash, a), OK);
    await scrub.warmShownNames();
    const shelf = runs.sessionTokens(hash).files;
    const rec = runs.bgRuns.get(hash).p.deletedFiles[0];
    const said = deletedSaid(rec, "report.txt");
    for (const ref of [`"report.txt"`, `'report.txt'`, "@file:\"report.txt\""]) {
        const r = shelf.resolve(ref);
        assert.equal(r.file, undefined, ref);
        assert.equal(r.error, said, ref);
        assert.equal(r.deleted, true, ref);
        assert.equal(r.error.includes("QUIET-NAMED-BYTES"), false, ref);
    }
    // A held file of that name answers held, never the deleted record.
    const held = new FileShelf();
    held.noteDeleted(rec);
    const b = { ...a, id: fileId(hash, 2), sha256: "another-sha", data: "d2", doc: "d2" };
    held.note(b);
    assert.equal(held.resolve('"report.txt"').file, b);
    assert.equal(held.resolve(b.id).file, b);
    assert.equal(held.resolve(a.id).deleted, true, "the old id still answers deleted");
    const { request, log } = await captureAfterRead(hash);
    assert.equal(count(request + log + said, "QUIET-NAMED-BYTES"), 0);
});

// --- D11: rows gone, tombstones, and a blob no other row holds goes ---

test("RED TEAM (delete attached D11): after the delete both value rows are gone with the deleted tombstone and no blob stays that no other row holds", T, async () => {
    const before = await blobCount();
    const hash = H(), a = await attach(hash, 1, "a.txt", "D11-UNIQUE-CONTENT");
    hold(hash, [a]);
    assert.equal(await blobCount(), before + 2, "two rows, two blobs");
    assert.deepEqual(await del(hash, a), OK);
    const keys = await rowKeys();
    assert.deepEqual([keys.includes(a.data), keys.includes(a.doc)], [false, false]);
    assert.equal(await blobCount(), before, "an unreferenced blob stayed");
    await assert.rejects(values.get(a.data), (e) => e.message === `the stored value ${a.data} held a file the person deleted, so it cannot be read again.`);
    await assert.rejects(values.get(a.doc), (e) => e.message === `the stored value ${a.doc} held a file the person deleted, so it cannot be read again.`);
    // A file with one row (doc and data the same key): one row, one tombstone, one blob gone.
    const hash2 = H();
    const text = "D11-ONE-ROW";
    const one = await values.put(new Blob([text]), { format: "bytes", session: hash2, held: true });
    const f = { id: fileId(hash2, 1), name: "one.txt", type: "text/plain", sha256: one.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: one.key, doc: one.key };
    hold(hash2, [f]);
    assert.deepEqual(await del(hash2, f), OK);
    assert.equal((await rowKeys()).includes(one.key), false);
    assert.equal(await blobCount(), before);
    await assert.rejects(values.get(one.key), (e) => e.message === `the stored value ${one.key} held a file the person deleted, so it cannot be read again.`);
    const { request, log } = await captureAfterRead(hash2);
    assert.equal(count(request + log, "D11-UNIQUE-CONTENT"), 0);
});

// --- D9: ml.fs, the shell's manifests, the Python mount, the agent loop and ml.table after a delete ---

test("RED TEAM (delete attached D9a): ml.fs keeps Node's plain ENOENT for a deleted file, its handle folder and a wrong name, and the deleted sentence travels only in the relay's stash", T, async () => {
    const rec = { id: "a000001", name: "a.txt", size: 9, turn: 1, at: Date.UTC(2026, 11, 25, 14, 3), by: "person" };
    const said = deletedSaid(rec, "a.txt");
    assert.equal(said, `'/files/attached/a000001/a.txt' was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.`);
    const w = fsOver({ sessions: { s1: [{ handle: "b000002", name: "held.txt", bytes: "HELD-SIBLING" }] }, deleted: { s1: [rec] } });
    try {
        await assert.rejects(w.fs.stat("/files/attached/a000001/b.txt"), (e) => {
            assert.equal(e.code, "ENOENT");
            assert.equal(e.syscall, "stat");
            assert.equal(e.path, "/files/attached/a000001/b.txt");
            assert.equal(e.message, "ENOENT: no such file or directory, stat '/files/attached/a000001/b.txt'");
            assert.equal(e.message.includes("was deleted"), false);
            return true;
        });
        assert.deepEqual(w.relay.deletedSaid(), [], "a wrong name's missing file is not recorded as deleted");
        await assert.rejects(w.fs.stat("/files/attached/a000001/a.txt"), (e) => e.code === "ENOENT" && e.syscall === "stat"
            && e.message === "ENOENT: no such file or directory, stat '/files/attached/a000001/a.txt'");
        assert.deepEqual(w.relay.deletedSaid(), [said]);
        await assert.rejects(w.fs.readFile("/files/attached/a000001/a.txt", "utf8"), (e) => e.code === "ENOENT" && e.syscall === "open"
            && e.message === "ENOENT: no such file or directory, open '/files/attached/a000001/a.txt'");
        await assert.rejects(w.fs.stat("/files/attached/a000001"), (e) => e.code === "ENOENT" && e.syscall === "stat"
            && e.message === "ENOENT: no such file or directory, stat '/files/attached/a000001'");
        assert.deepEqual(w.relay.deletedSaid(), [said], "one sentence a file, however many forms asked");
        await assert.rejects(w.fs.readdir("/files/attached/a000001"), (e) => e.code === "ENOENT" && e.syscall === "scandir"
            && e.message === "ENOENT: no such file or directory, scandir '/files/attached/a000001'");
        assert.equal(await w.fs.readFile("/files/attached/b000002/held.txt", "utf8"), "HELD-SIBLING");
        assert.deepEqual(await w.fs.readdir("/files/attached"), ["b000002"]);
    } finally { w.end(); }
    // The worker's sheet: only an ENOENT line naming the deleted file's id gains the sentence, once.
    const threw = `The exec threw: Error: ENOENT: no such file or directory, stat '/files/attached/a000001/a.txt'`;
    assert.equal(withDeletedSaid(threw, [said]), `${threw}\n${said}`);
    assert.equal(withDeletedSaid(threw, ["@file:a000001 was deleted."]), `${threw}\n@file:a000001 was deleted.`);
    assert.equal(withDeletedSaid(`${threw}\n${said}`, [said]), `${threw}\n${said}`);
    assert.equal(withDeletedSaid(threw, ["'/files/attached/a000002/a.txt' was deleted."]), threw);
    assert.equal(withDeletedSaid(threw, []), threw);
    assert.equal(withDeletedSaid("The exec threw: TypeError: x", [said]), "The exec threw: TypeError: x");
    assert.equal(withDeletedSaid("caught ENOENT /files/attached/a000001/a.txt", [said]), "caught ENOENT /files/attached/a000001/a.txt");
});

test("RED TEAM (delete attached D9b): every shipped program whose manifest describes its call places the session's files for the host, a /files operand on any of them is refused as on-disk, and an undescribed program is refused with the exact mounted path", T, () => {
    const mount = "/files", shown = "~/git/proj/window-ml-files";
    const sess = { cwd: "/w", files: { mount, session: "s1", shown } };
    const p = "/files/attached/aaaaaaa/a.txt";
    const cases = [
        ["cat", ["cat", p]], ["head", ["head", p]], ["tail", ["tail", p]], ["wc", ["wc", p]],
        ["ls", ["ls", p]], ["find", ["find", p]], ["rm", ["rm", p]], ["rmdir", ["rmdir", p]], ["unlink", ["unlink", p]],
        ["cp", ["cp", p, "/tmp/out"]], ["mv", ["mv", p, "/tmp/out"]], ["jq", ["jq", ".", p]], ["rg", ["rg", "pat", p]],
        ["git", ["git", "-C", "/w", "status", "--", p]], ["gh", ["gh", "api", p]], ["pwd", ["pwd"]],
    ];
    assert.deepEqual(cases.map(([n]) => n).sort(), Object.keys(SHIPPED_MANIFESTS).sort(), "the list of shipped programs moved; a new one has not been checked for /files placement");
    for (const [name, argv] of cases) {
        const plan = planSpawn(parseShRun([argv]), sess);
        assert.equal(plan.filesRefusal, undefined, `${name} was refused its /files operand: ${plan.filesRefusal}`);
        assert.deepEqual(plan.spawn.files, { mount: "/files", session: "s1" }, `${name} did not place the session's files`);
    }
    const refusal = (argv) => planSpawn(parseShRun([argv]), sess).filesRefusal;
    assert.equal(refusal(["python3", p]), `/files is on disk while the host is connected: ${shown}/attached/aaaaaaa/a.txt`);
    assert.equal(refusal(["myprog", `--flag=${p}`]), `/files is on disk while the host is connected: ${shown}/attached/aaaaaaa/a.txt`);
    assert.equal(refusal(["cat", `--file=${p}`]), `/files is on disk while the host is connected: ${shown}/attached/aaaaaaa/a.txt`);
    assert.equal(refusal(["pwd", p]), `/files is on disk while the host is connected: ${shown}/attached/aaaaaaa/a.txt`);
    assert.equal(refusal(["myprog", "/files"]), `/files is on disk while the host is connected: ${shown}`);
    assert.equal(refusal(["myprog", "/files/attached/"]), `/files is on disk while the host is connected: ${shown}/attached/`);
    // With the host disconnected no /files path is refused as on-disk, and no files are placed.
    for (const argv of [["python3", p], ["cat", p]]) {
        const plan = planSpawn(parseShRun([argv]), { cwd: "/w" });
        assert.equal(plan.filesRefusal, undefined, argv.join(" "));
        assert.equal(plan.spawn.files, undefined, argv.join(" "));
    }
});

test("RED TEAM (delete attached D9c): the Python mount keeps a deleted file's words only for its own path and the folder above it, never for a wrong name or a longer path that is not deleted, and drops them at the next cell", T, () => {
    const rec = { id: "aaaaaaa", name: "a.txt", size: 9, turn: 1, at: Date.UTC(2026, 11, 25, 14, 3), by: "person" };
    const SAID = deletedSaid(rec, "a.txt");
    const ops = [];
    class ErrnoError extends Error { constructor(errno) { super(`errno ${errno}`); this.errno = errno; } }
    class Interrupted extends Error {}
    let nodeId = 0, root, pending, m;
    const FS = {
        ErrnoError, open() {}, unmount() {}, mkdirTree() {}, chdir() {},
        isDir: (mode) => (mode & 0o170000) === 0o040000,
        createNode(parent, name, mode, _dev) {
            return { id: ++nodeId, parent, name, mode, mount: parent ? parent.mount : pending };
        },
        mount(type, _opts, _at) {
            const mnt = { type, root: null };
            pending = mnt;
            let r;
            try { r = type.mount({}); } finally { pending = null; }
            r.mount = mnt;
            mnt.root = r;
            root = r;
            return r;
        },
    };
    const call = (op, args) => {
        ops.push({ op, args: args.map((a) => (typeof a === "string" ? a : JSON.stringify(a))) });
        if (op === "stat") {
            const p = args[0];
            if (p === "attached/aaaaaaa/a.txt" || p === "attached/aaaaaaa") throw new FilesReplyError("ENOENT", SAID, true);
            throw new FilesReplyError("ENOENT", `ENOENT: no such file or directory, stat '${p}'`);
        }
        if (op === "opendir" && args[0] === "attached") return { entries: [{ name: "bbbbbbb", kind: "dir", size: 0, mtimeMs: 0, hidden: false, readonly: false }] };
        throw new Error(`unexpected ${op} ${JSON.stringify(args)}`);
    };
    m = makeFilesMount({ FS, ERRNO_CODES: { ENOENT: 44, EACCES: 13, EIO: 29, EINTR: 27, ENOSPC: 51 }, call, data: new Uint8Array(16), Interrupted });
    m.remount();
    const attached = FS.createNode(root, "attached", 0o040755, 0);
    const handle = FS.createNode(attached, "aaaaaaa", 0o040755, 0);
    const file = FS.createNode(handle, "a.txt", 0o100644, 0);
    let err;
    try { m.type.node_ops.getattr(file); } catch (e) { err = e; }
    assert.ok(err instanceof ErrnoError);
    assert.equal(err.errno, 44);
    assert.deepEqual(ops, [{ op: "stat", args: ["attached/aaaaaaa/a.txt"] }]);
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa/a.txt`), SAID);
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa/b.txt`), undefined);
    assert.equal(m.deletedSaid(`/files/attached/bbbbbbb/a.txt`), undefined);
    // A longer path under the deleted file is asked of the reader whole, and its plain ENOENT is not a deleted file's.
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa/a.txt/extra`), undefined);
    assert.deepEqual(ops.at(-1), { op: "stat", args: [`attached/aaaaaaa/a.txt/extra`] });
    // The traceback's FileNotFoundError, with the file's own path.
    const line = `Traceback (most recent call last):\nFileNotFoundError: [Errno 44] No such file or directory: '/files/attached/aaaaaaa/a.txt'`;
    assert.equal(m.inWords(line), `Traceback (most recent call last):\nFileNotFoundError: [Errno 44] ${SAID}: '/files/attached/aaaaaaa/a.txt'`);
    const wrong = `FileNotFoundError: [Errno 44] No such file or directory: '/files/attached/aaaaaaa/b.txt'`;
    assert.equal(m.inWords(wrong), wrong);
    // A folder containing a second path: the file under the folder is in `gone` by the folder's path; a wrong name is not.
    err = undefined;
    try { m.type.node_ops.getattr(handle); } catch (e) { err = e; }
    assert.ok(err instanceof ErrnoError && err.errno === 44);
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa`), SAID);
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa/b.txt`), undefined);
    // The mount itself still lists the attached folder.
    assert.deepEqual(m.type.node_ops.readdir(attached), [".", "..", "bbbbbbb"]);
    // Next cell: the words are dropped, with no request.
    const before = ops.length;
    m.remount();
    assert.equal(m.deletedSaid(`/files/attached/aaaaaaa/a.txt`), undefined);
    assert.equal(m.inWords(line), line);
    assert.equal(ops.length, before);
});

test("RED TEAM (delete attached D9d): after a delete in the middle of a run, dereference and look answer the deleted sentence by id and by quoted name, never the page bytes, and the held sibling still reads", T, async () => {
    const tokenStore = new TokenStore();
    const pdf = tokenStore.files.note({
        id: fileId("abcdef", 0), name: "report.pdf", type: "application/pdf", bytes: 900, pages: 4, read: 4, turn: 1,
        doc: "k-doc", data: "k-data", sha256: "aa", chars: 100, figures: [], scans: [],
    });
    const log = tokenStore.files.note({
        id: fileId("abcdef", 1), name: "server.log", type: "text/plain", bytes: 15, lines: 4, pages: 0, read: 0, turn: 1,
        doc: "k-log", data: "k-log", sha256: "bb", chars: 15, figures: [], scans: [],
    });
    tokenStore.files.nameShown = (n) => n;
    const rec = deletedRecord(pdf, Date.UTC(2026, 11, 25, 14, 3));
    const said = deletedSaid(rec, "report.pdf");
    const pdfDoc = JSON.stringify({ pages: [1, 2, 3, 4].map((n) => ({ n, kind: "text", text: `SECRET-PAGE-TEXT-${n}` })) });
    const reads = [], drawn = [], got = [], results = [];
    const turns = [
        { content: "", tool_calls: [{ id: "c1", name: "dereference", arguments: { token: `@file:${pdf.id}` } }] },
        { content: "", tool_calls: [{ id: "c2", name: "look", arguments: { doc: `@file:${pdf.id}`, pages: "1", question: "q" } }] },
        { content: "", tool_calls: [] },
        { content: "done", tool_calls: [] },
    ];
    let i = 0;
    const tool = (name) => ({ name, description: "", parameters: { type: "object", properties: {} } });
    await runAgentLoop("redteam-d9d", { tools: [tool("dereference"), tool("look")], maxSteps: () => 10, toolTokens: true, runHash: "abcdef", tokenStore,
        readText: async (key) => { reads.push(key); return key === "k-doc" ? pdfDoc : "SECRET-LOG-TEXT-7"; },
        renderPages: async (key, pages) => { drawn.push({ key, pages }); return pages.map((n) => ({ image: `data:image/png;base64,P${n}` })); },
    }, {
        callModel: async () => {
            if (i === 2) {
                i++;
                tokenStore.files.noteDeleted(rec);
                return { content: "", tool_calls: [
                    { id: "c3", name: "dereference", arguments: { token: `@file:${pdf.id}` } },
                    { id: "c4", name: "dereference", arguments: { token: `@file:"report.pdf"` } },
                    { id: "c5", name: "look", arguments: { doc: `@file:"report.pdf"`, pages: "1", question: "q" } },
                    { id: "c6", name: "dereference", arguments: { token: `@file:${log.id}` } },
                ] };
            }
            return turns[i++];
        },
        runTool: async (name, args) => { got.push({ name, args }); return { result: "looked" }; },
        autoApprove: () => null,
        buildMessages: (task) => [{ role: "user", content: task }],
        pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
        pushToolResult: (m, c, result) => { results.push({ name: c.name, id: c.id, result }); m.push({ role: "tool", content: result }); },
    });
    assert.deepEqual(reads, ["k-doc", "k-log"]);
    assert.deepEqual(drawn, [{ key: "k-data", pages: [1] }]);
    assert.equal(got.length, 1);
    assert.equal(got[0].name, "look");
    assert.equal(results.length, 6);
    assert.ok(results[0].result.includes("SECRET-PAGE-TEXT-1"));
    assert.equal(results[1].result, "looked");
    for (const r of results.slice(2, 5)) assert.equal(r.result, `Error: ${said}`, r.id);
    assert.ok(results[5].result.includes("SECRET-LOG-TEXT-7"));
    for (const r of results.slice(2, 5)) {
        assert.equal(r.result.includes("SECRET-PAGE-TEXT"), false, r.id);
        assert.equal(r.result.includes("P1"), false, r.id);
    }
});

test("RED TEAM (delete attached D9e): ml.table answers a deleted file's stamped ENOENT with the fixed deleted sentence and any other ENOENT with no such file, never the reader's own text, and a real table still reads", T, async () => {
    const id = fileId("abcdef", 0);
    const path = `/files/attached/${id}/a.txt`;
    const rec = { id, name: "a.txt", size: 9, turn: 1, at: Date.UTC(2026, 11, 25, 14, 3), by: "person" };
    const said = deletedSaid(rec, "a.txt");
    const stampAt = " was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.";
    const answer = (data, source = { kind: "file", label: `@file:${id}` }) => ({ seq: 3, value: { source, data } });
    const read = async (file, data = { kind: "file", path }, source) => tableAnswerBytes(answer(data, source), {
        stored: async () => assert.fail("stored read"), file, forms: async () => assert.fail("forms read"),
    });
    let r = await read(async () => { throw Object.assign(new Error("x"), { code: "ENOENT", why: "deleted", message: said }); });
    assert.equal("buffer" in r, false);
    assert.deepEqual(r.answer, { seq: 3, error: { code: "ENOENT", message: `ml.table("@file:${id}"): that file${stampAt}` } });
    r = await read(async () => { throw Object.assign(new Error(said), { code: "ENOENT", why: "deleted", message: said }); }, { kind: "file", path }, { kind: "file" });
    assert.deepEqual(r.answer, { seq: 3, error: { code: "ENOENT", message: `ml.table(${JSON.stringify(path)}): that file${stampAt}` } });
    // The sentence without the reader's why, or why without a stamped sentence, is no such file.
    for (const err of [
        Object.assign(new Error(said), { code: "ENOENT", message: said }),
        Object.assign(new Error("plain"), { code: "ENOENT", why: "deleted", message: "plain" }),
    ]) {
        r = await read(async () => { throw err; }, { kind: "file", path }, { kind: "file" });
        assert.equal(r.answer.error.message, `ml.table(${JSON.stringify(path)}): no such file.`);
    }
    r = await read(async () => { throw new Error("boom"); }, { kind: "file", path }, { kind: "file" });
    assert.deepEqual(r.answer, { seq: 3, error: { code: "Failed", message: `ml.table(${JSON.stringify(path)}): the file could not be read (Failed).` } });
    assert.equal(fileReadSaid("ENOENT", { why: "deleted", message: said }, false), `that file${stampAt}`);
    assert.equal(fileReadSaid("ENOENT", { message: said }, false), "no such file.");
    assert.equal(fileReadSaid("ENOENT", { why: "deleted", message: `'/files/attached/${id}/a.txt' was deleted at 2020-01-01 00:00 by the person` }, false), "no such file.");
    // Control: a real table still reads, its buffer is the read one, and the path is gone from the cell's data.
    const csv = new TextEncoder().encode("a,b\n1,2\n").buffer;
    let readPath;
    r = await read(async (p) => { readPath = p; return csv; }, { kind: "file", path: `/files/attached/${id}/a.csv`, raw: true, header: true });
    assert.equal(readPath, `attached/${id}/a.csv`);
    assert.equal(r.buffer, csv);
    assert.equal(r.answer.seq, 3);
    assert.equal(r.answer.value.source.label, `@file:${id}`);
    assert.deepEqual(r.answer.value.data, { raw: true, header: true, kind: "value", format: "csv", delimiter: "," });
    assert.equal("path" in r.answer.value.data, false);
});

// --- D10: the built offscreen servers (preview, thumbnail, read) after a delete ---

test("RED TEAM (delete attached D10): files.preview, files.thumbnail and files.read answer a deleted file or its handle folder with their own not-found sentence, draw nothing, and never forward the deleted sentence or its path; held files still read", T, async () => {
    const hash = H();
    const textFile = await attach(hash, 1, "held.txt", "HELD-TEXT-OK");
    const pngBytes = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 1, 0, 0, 0, 1, 8, 6, 0, 0, 0]);
    const pngRow = await values.put(new Blob([pngBytes]), { format: "bytes", session: hash, held: true });
    const pngFile = { id: fileId(hash, 2), name: "pic.png", type: "image/png", sha256: pngRow.blob, bytes: pngBytes.length, pages: 0, read: 0, turn: 1, figures: [], scans: 0, data: pngRow.key, doc: pngRow.key };
    const gone = deletedRecord({ id: fileId(hash, 3), name: "gone.txt", bytes: 9, turn: 1 }, Date.UTC(2026, 11, 25, 14, 3));
    const w = readerSetup([textFile, pngFile], { hash, deleted: [gone] });
    const preview = filesPreviewServer({ open: () => w.reader.openChannel("files") });
    const DRAWN = { image: "data:image/webp;base64,AAAA", width: 1, height: 1 };
    const draws = [];
    const thumb = filesThumbServer({ open: () => w.reader.openChannel("files"), draw: async (req) => {
        draws.push({ kind: req.bytes?.constructor?.name, length: req.bytes?.byteLength ?? req.bytes?.length, width: req.width, height: req.height });
        return DRAWN;
    } });
    const read = filesReadServer({ open: (onMasked) => w.reader.openChannel("files", { onMasked }) });
    for (const p of [`attached/${gone.id}/gone.txt`, `attached/${gone.id}`]) {
        const pv = await preview.preview(hash, p);
        assert.deepEqual(pv, { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile }, p);
        assert.equal(JSON.stringify(pv).includes("was deleted"), false, p);
        assert.equal(JSON.stringify(pv).includes("gone"), false, p);
        const th = await thumb.thumbnail(hash, p);
        assert.deepEqual(th, { fail: "not-found", message: THUMB_SENTENCE.noSuchFile }, p);
        assert.equal(JSON.stringify(th).includes("was deleted"), false, p);
        const rd = await read.read(hash, p, 0, 10);
        assert.deepEqual(rd, { fail: "not-found", message: READ_SENTENCE.missing }, p);
        assert.equal(JSON.stringify(rd).includes("was deleted"), false, p);
        assert.equal(JSON.stringify(rd).includes(String(gone.id)), false, p);
    }
    assert.deepEqual(draws, [], "a deleted file reached the drawing");
    // Controls: the held text file previews and reads, and the held PNG draws and reads its bytes.
    assert.deepEqual(await preview.preview(hash, `attached/${textFile.id}/held.txt`), { ok: { size: 12, text: "HELD-TEXT-OK", read: 12, stopped: false } });
    const pvPng = await preview.preview(hash, `attached/${pngFile.id}/pic.png`);
    assert.deepEqual(pvPng, { ok: { size: 29, read: 29, stopped: false } });
    const th = await thumb.thumbnail(hash, `attached/${pngFile.id}/pic.png`);
    assert.equal(th.ok.image, DRAWN.image);
    assert.deepEqual([th.ok.width, th.ok.height, th.ok.size, th.ok.source], [1, 1, 29, { width: 1, height: 1, format: "png" }]);
    assert.equal(typeof th.ok.mtimeMs, "number");
    assert.equal(draws.length, 1);
    assert.deepEqual([draws[0].length, draws[0].width, draws[0].height], [29, 1, 1]);
    const rd = await read.read(hash, `attached/${textFile.id}/held.txt`, 0, 12);
    assert.equal(rd.ok.size, 12);
    assert.equal(rd.ok.base64, Buffer.from("HELD-TEXT-OK").toString("base64"));
    assert.match(rd.ok.version, /^[0-9a-f]{32}$/);
    assert.equal("masked" in rd.ok, false);
});

// --- D12: after worker eviction the record and the answer stay, and the file never comes back ---

test("RED TEAM (delete attached D12): after the delete and a fresh read from storage, the shelf, payload and record stay and the file is not listed or readable", T, async () => {
    const hash = H(), a = await attach(hash, 1, "evict.txt", "EVICT-SECRET\n");
    store.putSummary({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory(hash, { kind: "agent", messages: [{ role: "user", content: "hi" }], payload: payload(hash, [a]) });
    await store.flush();
    hold(hash, [a]);
    assert.deepEqual(await del(hash, a), OK);
    // Worker evicted: memory gone, storage kept.
    runs.bgRuns.delete(hash);
    runs.releaseSessionTokens(hash);
    const read = await new SessionStore(indexedDbBackend(sessions), {}).payload(hash);
    assert.equal((read.files ?? []).some((f) => f.id === a.id), false);
    assert.deepEqual(read.deletedFiles.map((d) => [d.id, d.name, d.by]), [[a.id, "evict.txt", "person"]]);
    assert.deepEqual((local[`ml_bgrun_${hash}`].p.deletedFiles ?? []).map((d) => d.id), [a.id]);
    assert.equal((local[`ml_bgrun_${hash}`].p.files ?? []).some((f) => f.id === a.id), false);
    // A fresh shelf from the stored record answers the deleted sentence, and no read gets a byte.
    const fresh = new FileShelf();
    fresh.nameShown = (n) => n;
    for (const f of read.files ?? []) fresh.note(f);
    for (const d of read.deletedFiles ?? []) fresh.noteDeleted(d);
    const said = deletedSaid(read.deletedFiles[0], "evict.txt");
    assert.equal(fresh.resolve(a.id).error, said);
    assert.equal(fresh.resolve('"evict.txt"').error, said);
    assert.equal(said.includes("EVICT-SECRET"), false);
    await assert.rejects(values.get(a.data), (e) => e.message === `the stored value ${a.data} held a file the person deleted, so it cannot be read again.`);
    await assert.rejects(values.get(a.doc), (e) => e.message === `the stored value ${a.doc} held a file the person deleted, so it cannot be read again.`);
    assert.deepEqual(await savedOrHeldFiles(hash), []);
    // A restored run of the next worker holds the record and no file.
    const restored = hold(hash, read.files ?? []);
    restored.deletedFiles = read.deletedFiles;
    assert.deepEqual(runs.attachedFilesOf(hash)?.map((f) => f.id) ?? [], []);
    await scrub.warmShownNames();
    const shelf2 = runs.sessionTokens(hash).files;
    assert.equal(shelf2.resolve(a.id).error, said);
    const { request, log } = await captureAfterRead(hash);
    assert.equal(count(request + log + said, "EVICT-SECRET"), 0);
});

// --- D14: the handle is never given again ---

test("RED TEAM (delete attached D14): the next handle counts the deleted file, and the old id and old name still answer deleted while the new file reads by its own id", T, async () => {
    const hash = H(), a = await attach(hash, 1, "old.txt", "OLD-D14");
    hold(hash, [a]);
    runs.sessionTokens(hash);
    assert.deepEqual(await del(hash, a), OK);
    await scrub.warmShownNames();
    const shelf = runs.sessionTokens(hash).files;
    const n = shelf.nextNumber;
    assert.equal(n, 2, "the deleted file counts toward the next handle");
    const b = await attach(hash, n, "new.txt", "NEW-D14");
    assert.notEqual(b.id, a.id);
    assert.equal(b.id, fileId(hash, 2));
    assert.deepEqual(runs.bgRuns.get(hash).p.files, []);
    runs.bgRuns.get(hash).p.files = [b];
    shelf.note(b);
    assert.equal(shelf.resolve(a.id).deleted, true);
    assert.equal(shelf.resolve(a.id).error, deletedSaid(runs.bgRuns.get(hash).p.deletedFiles[0], "old.txt"));
    assert.equal(shelf.resolve(fileRef(a)).deleted, true);
    assert.equal(shelf.resolve('"old.txt"').deleted, true);
    assert.equal(shelf.resolve(b.id).file, b);
    assert.equal(shelf.resolve('"new.txt"').file, b);
    assert.equal(attachedPath(b), `/files/attached/${b.id}/new.txt`);
    assert.equal(attachedPath(a), `/files/attached/${a.id}/old.txt`);
    assert.equal(shelf.resolve(b.id).error, undefined);
    assert.equal(await textOf(b.data), "NEW-D14");
    await assert.rejects(values.get(a.data), (e) => e.message.includes("held a file the person deleted"));
});

// --- D15: delete then attach the same name ---

test("RED TEAM (delete attached D15): a new file under a deleted name answers by name, the old id answers deleted only, the record keeps its name and no old-id read sees the new bytes", T, async () => {
    for (const [i, text] of ["OLD-CONTENT-15", "OLD-SAME-BYTES-15"].entries()) {
        const hash = H(), a = await attach(hash, 1, "same.txt", text);
        hold(hash, [a]);
        runs.sessionTokens(hash);
        assert.deepEqual(await del(hash, a), OK);
        await scrub.warmShownNames();
        const shelf = runs.sessionTokens(hash).files;
        const b = await attach(hash, shelf.nextNumber, "same.txt", i === 0 ? "NEW-CONTENT-15" : text);
        runs.bgRuns.get(hash).p.files = [b];
        shelf.note(b);
        // The held file answers by name; the deleted record is not substituted.
        assert.equal(shelf.resolve('"same.txt"').file?.id, b.id, text);
        assert.equal(shelf.resolve(b.id).file?.id, b.id, text);
        const old = shelf.resolve(a.id);
        assert.equal(old.file, undefined, text);
        assert.equal(old.deleted, true, text);
        assert.equal(old.error, deletedSaid(runs.bgRuns.get(hash).p.deletedFiles[0], "same.txt"), text);
        assert.equal(old.error.includes("NEW-CONTENT-15"), false, text);
        assert.equal(runs.bgRuns.get(hash).p.deletedFiles[0].name, "same.txt", "the record's name stays");
        const gotB = await textOf(b.data);
        assert.equal(gotB.startsWith(i === 0 ? "NEW-CONTENT-15" : text), true, text);
        await assert.rejects(values.get(a.data), (e) => e.message === `the stored value ${a.data} held a file the person deleted, so it cannot be read again.`, text);
    }
});

// --- D16: a blob another session holds stays ---

test("RED TEAM (delete attached D16): only this session's rows and hold go, another session reads the bytes, and after both delete the shared blob goes with the last row", T, async () => {
    const A = H(), B = H();
    const text = "SHARED-D16-BYTES";
    const data = await values.put(new Blob([text]), { format: "bytes", session: A, held: true });
    const doc = await values.put(new Blob([`${text} read`]), { format: "paged", session: A, held: true });
    assert.equal(await values.claim(data.key, B), true);
    assert.equal(await values.claim(doc.key, B), true);
    const fA = { id: fileId(A, 1), name: "a.txt", type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: data.key, doc: doc.key };
    const fB = { ...fA, id: fileId(B, 1) };
    hold(A, [fA]); hold(B, [fB]);
    runs.sessionTokens(A); runs.sessionTokens(B);
    const blobsBefore = await blobCount();
    assert.deepEqual(await del(A, fA), OK);
    // A's record exists, A reads nothing by pointer; the rows stay shared for B.
    assert.equal(runs.sessionTokens(A).files.resolve(fA.id).deleted, true);
    assert.equal(runs.sessionTokens(A).files.resolve("\"a.txt\"").deleted, true);
    // The row stays shared: get() still reads it for B, and B's shelf still holds its file.
    assert.equal(await textOf(data.key), text);
    assert.equal(await textOf(doc.key), `${text} read`);
    assert.deepEqual((await values.rows()).filter((r) => r.key === data.key || r.key === doc.key).map((r) => r.sessions), [[B], [B]]);
    assert.equal(await listed(B).then((l) => l.length), 1);
    assert.equal(await blobCount(), blobsBefore, "the shared blobs stay while B holds them");
    // Control: deleting B too removes the last row and the blob.
    assert.deepEqual(await del(B, fB), OK);
    assert.equal((await rowKeys()).some((k) => k === data.key || k === doc.key), false);
    assert.equal(await blobCount(), blobsBefore - 2);
});

// --- D18: hostile names in the deleted record ---

test("RED TEAM (delete attached D18): a hostile stored name is cleaned, the model sentence carries no raw direction, invisible or control character, and a secret-masked name's line uses its shown name", T, async () => {
    const names = [
        "<img src=x onerror=alert(1)>.txt",
        `a${"\u202E"}b.txt`,
        `a${"\u200B"}b.txt`,
        `a\u0007\nb.txt`,
        `${"x".repeat(300)}.txt`,
    ];
    for (const raw of names) {
        const hash = H();
        const a = await attach(hash, 1, raw, "HOSTILE-NAME-BYTES");
        hold(hash, [a]);
        assert.deepEqual(await del(hash, a), OK);
        const rec = runs.bgRuns.get(hash).p.deletedFiles[0];
        assert.equal(rec.name, cleanFileName(raw), `stored name for ${JSON.stringify(raw.slice(0, 20))}`);
        assert.equal(rec.name.length <= 120, true, "the stored name is capped");
        assert.equal(/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(rec.name), false, `stored record keeps a raw character: ${JSON.stringify(rec.name)}`);
        assert.equal(rec.name, a.name, "the record keeps the cleaned stored name");
        const said = deletedSaid(rec, rec.name);
        assert.equal(/[\p{Cc}\p{Cf}\u2028\u2029]/u.test(said), false, `raw control/format char in ${JSON.stringify(said)}`);
        assert.equal(said.includes(rec.name), true, "the sentence names the file as stored");
        assert.equal(said.includes("HOSTILE-NAME-BYTES"), false);
        // The sentence is a plain string: markup in a name is only text there, never markup the sentence carries.
        const saidBlocks = [{ role: "tool", content: said }];
        assert.equal(JSON.stringify(saidBlocks).includes("HOSTILE-NAME-BYTES"), false);
        const { request, log } = await captureAfterRead(hash);
        assert.equal(count(request + log + said, "HOSTILE-NAME-BYTES"), 0);
    }
    // A name holding a registered secret: the live turn's line carries the shown name, never the secret.
    const hash = H();
    const a = await attach(hash, 1, `k-${SECRET}.txt`, "SECRET-NAME-BYTES");
    hold(hash, [a]);
    const shown = maskName(a.name, await sessionFakeForms(hash));
    assert.equal(shown, "k-[REDACTED:DB_PASS].txt");
    const lines = await live(hash, async () => assert.deepEqual(await del(hash, a, shown), OK));
    assert.deepEqual(lines, [lineFor(a, shown)]);
    assert.equal(lines[0].includes(SECRET), false);
    assert.deepEqual(await listed(hash), []);
});

// --- D23: every deleted answer the model can read shows the name as the model was shown it ---

test("RED TEAM (delete attached D23): a secret-masked name is masked in every deleted answer the model reads, from FileShelf.resolve in every form and from the path reader, and a shelf that cannot tell the shown name fails closed to the id alone", T, async () => {
    const hash = H();
    const raw = `k-${SECRET}.txt`;
    const a = await attach(hash, 1, raw, "D23-SECRET-BYTES");
    const forms = await sessionFakeForms(hash);
    const shown = maskName(a.name, forms);
    assert.equal(shown, "k-[REDACTED:DB_PASS].txt");
    assert.notEqual(shown, a.name);
    const rec = deletedRecord(a, Date.UTC(2026, 11, 25, 14, 3));
    const stamp = "2026-12-25 14:03 UTC";
    const said = deletedSaid({ ...rec, name: shown }, shown);
    assert.equal(said, `'/files/attached/${a.id}/${shown}' was deleted at ${stamp} by the person; its contents are gone.`);
    assert.equal(said.includes(SECRET), false);
    const shelf = new FileShelf();
    shelf.nameShown = (n) => maskName(n, forms);
    shelf.noteDeleted(rec);
    const refs = [
        ["id", a.id], ["file ref", fileRef(a)], ["@file ref", `@file:${a.id}`],
        ["quoted stored", `"${a.name}"`], ["single-quoted stored", `'${a.name}'`], ["@file quoted stored", `@file:"${a.name}"`],
        ["quoted shown", `"${shown}"`], ["single-quoted shown", `'${shown}'`], ["@file quoted shown", `@file:"${shown}"`],
    ];
    for (const [kind, ref] of refs) {
        const r = shelf.resolve(ref);
        assert.equal(r.file, undefined, kind);
        assert.equal(r.deleted, true, kind);
        assert.equal(r.error, said, kind);
        assert.equal(r.error.includes(SECRET), false, kind);
        assert.equal(r.error.includes(a.name), false, kind);
    }
    // A shelf that cannot tell the shown name fails closed: the id alone, never the stored name.
    const closed = new FileShelf();
    closed.noteDeleted(rec);
    const shut = closed.resolve(a.id);
    assert.equal(shut.deleted, true);
    assert.equal(shut.error, `${fileRef(a)} was deleted at ${stamp} by the person; its contents are gone.`);
    assert.equal(shut.error.includes(SECRET), false);
    assert.equal(shut.error.includes(a.name), false);
    // Every path read of the deleted file, by its stored or its shown name, answers the shown-name sentence, never the secret.
    const w = readerSetup([], { hash, forms, deleted: [rec] });
    const ch = w.reader.openChannel("files");
    ch.setSession(hash);
    const t = await ch.begin();
    for (const name of [a.name, shown]) {
        const p = `attached/${a.id}/${name}`;
        for (const [op, call] of [
            ["stat", () => ch.stat(p)],
            ["opendir", () => ch.opendir(p, { limit: 10 })],
            ["open", () => ch.open(p)],
            ["statfs", () => ch.statfs(p)],
            ["copyfile", () => ch.copyFile?.(p, "agent/copied.txt", "w", t)],
        ]) {
            let err;
            try { await call(); } catch (e) { err = e; }
            assert.ok(err, `${op} ${name}: a deleted file was read`);
            assert.equal(err.code, "ENOENT", `${op} ${name}`);
            assert.equal(err.why, "deleted", `${op} ${name}: ${err.message}`);
            assert.equal(err.message, said, `${op} ${name}`);
            assert.equal(err.message.includes(SECRET), false, `${op} ${name}`);
            assert.equal(err.message.includes(a.name), false, `${op} ${name}`);
        }
    }
    await ch.abortTx(t);
    ch.dispose();
});

// --- D13: the deleted record on disk and the history a person reads ---

test("RED TEAM (delete attached D13): a deleted file leaves its six-field record in the saved history with the conversation verbatim and no byte of its text, keeps no run-log or housekeeping line, and the copy omits it too", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt", "D13-SECRET-BYTES-9f2");
    hold(hash, [a]);
    store.putSummary({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory(hash, {
        kind: "agent",
        messages: [{ role: "user", content: "D13 CONVERSATION MARKER" }, { role: "assistant", content: "reply" }],
        payload: payload(hash, [a]),
    });
    await store.flush();
    const logBefore = JSON.stringify(await runLog.forRun(hash));
    const hkBefore = JSON.stringify((await housekeeping.all()).filter((e) => e.key === hash));
    assert.deepEqual(hkBefore, "[]");
    const lines = await live(hash, async () => assert.deepEqual(await del(hash, a), OK));
    assert.deepEqual(lines, [lineFor(a)]);
    const hist = await store.history(hash);
    const rec = hist.payload.deletedFiles[0];
    assert.deepEqual(Object.keys(rec).sort(), ["at", "by", "id", "name", "size", "turn"], "only the record's six fields are stored");
    assert.deepEqual([rec.id, rec.name, rec.size, rec.turn, rec.by], [a.id, "a.txt", a.bytes, 1, "person"]);
    assert.equal(Number.isSafeInteger(rec.at), true);
    assert.equal(rec.at <= Date.now(), true);
    assert.deepEqual(hist.messages, [{ role: "user", content: "D13 CONVERSATION MARKER" }, { role: "assistant", content: "reply" }]);
    assert.deepEqual(hist.payload.files, []);
    assert.deepEqual(hist.payload.deletedFiles, [rec]);
    assert.equal(JSON.stringify(hist).includes("D13-SECRET-BYTES-9f2"), false, "a byte of the file is in the saved history");
    assert.equal(JSON.stringify(hist.messages).includes("D13 CONVERSATION MARKER"), true);
    // A fresh store with the worker's delete view (a copy's read) answers the same.
    const fresh = new SessionStore(indexedDbBackend(sessions), {
        flushMs: 60_000, payloadRead: async (h, p) => { assert.ok(await journal.fileDeletesReady()); return journal.withDeletes(h, p); },
    });
    const copy = await fresh.history(hash);
    assert.deepEqual(copy.payload.deletedFiles, [rec]);
    assert.deepEqual(copy.payload.files, []);
    assert.equal(JSON.stringify(copy).includes("D13-SECRET-BYTES-9f2"), false);
    // No run-log or housekeeping entry for a live delete, and the rows are gone.
    assert.equal(JSON.stringify(await runLog.forRun(hash)), logBefore);
    assert.equal(JSON.stringify((await housekeeping.all()).filter((e) => e.key === hash)), hkBefore);
    assert.deepEqual(await has(a), [false, false]);
});

// --- D19: a live run's model is told once and reads the deleted sentence ---

test("RED TEAM (delete attached D19): a delete during a live run queues one person line, and the run's next tool calls answer the deleted sentence, never the file's bytes or pages", T, async () => {
    registry._setRegistryForTest([{ name: "DB_PASS", value: SECRET }]);
    fireChange({ apiKey: { newValue: "x" } }, "sync");
    const hash = H(), a = await attach(hash, 1, "live.txt", "LIVE-RUN-BODY-19");
    hold(hash, [a]);
    await scrub.warmShownNames();
    const tokenStore = runs.sessionTokens(hash);
    const queue = [];
    runs.runInboxes.set(hash, { tabId: 1, queue });
    queue.push({ text: "earlier line" });
    const reads = [], looks = [], drawn = [], results = [];
    let delDone = false, calls = 0;
    const tool = (name) => ({ name, description: "", parameters: { type: "object", properties: {} } });
    try {
        await runAgentLoop("redteam-d19", {
            tools: [tool("dereference"), tool("look")], tokenStore, maxSteps: () => 8, toolTokens: true, runHash: hash,
            readText: async (key) => { reads.push(key); return "LIVE-RUN-BODY-19"; },
            renderPages: async (key, pages) => { drawn.push({ key, pages }); return pages.map((n) => ({ image: `data:image/png;base64,P${n}` })); },
        }, {
            callModel: async () => {
                calls++;
                if (calls === 1) return { content: "", tool_calls: [{ id: "c1", name: "dereference", arguments: { token: `@file:${a.id}` } }] };
                if (calls === 2) {
                    assert.deepEqual(await del(hash, a), OK);
                    delDone = true;
                    return { content: "", tool_calls: [
                        { id: "c2", name: "dereference", arguments: { token: `@file:${a.id}` } },
                        { id: "c3", name: "dereference", arguments: { token: `@file:"live.txt"` } },
                        { id: "c4", name: "look", arguments: { doc: `@file:${a.id}`, pages: "1", question: "q" } },
                    ] };
                }
                return { content: "done", tool_calls: [] };
            },
            runTool: async (name, args) => { looks.push({ name, args }); return { result: "looked" }; },
            autoApprove: () => null,
            buildMessages: (task) => [{ role: "user", content: task }],
            pushAssistant: (m, msg) => m.push({ role: "assistant", ...msg }),
            pushToolResult: (m, c, result) => { results.push({ name: c.name, id: c.id, result }); m.push({ role: "tool", content: result }); },
        });
    } finally { runs.runInboxes.delete(hash); }
    assert.equal(delDone, true);
    const rec = runs.bgRuns.get(hash).p.deletedFiles[0];
    const said = deletedSaid(rec, "live.txt");
    assert.equal(rec.id, a.id);
    assert.equal(rec.name, "live.txt");
    assert.deepEqual(reads, [a.doc], "a deleted file was read");
    assert.deepEqual(looks, [], "a look at a deleted document was dispatched");
    assert.deepEqual(drawn, []);
    assert.equal(results.length, 4);
    assert.ok(results[0].result.includes("LIVE-RUN-BODY-19"));
    for (const r of results.slice(1)) {
        assert.equal(r.result, `Error: ${said}`, `${r.id}: ${r.result}`);
        assert.equal(r.result.includes("LIVE-RUN-BODY-19"), false, r.id);
    }
    assert.deepEqual(queue, [
        { text: "earlier line" },
        { text: lineFor(a), notice: "files", person: { said: [`deleted '/files/attached/${a.id}/live.txt'`], count: 1 } },
    ]);
    assert.deepEqual(runs.bgRuns.get(hash).p.files, []);
    assert.deepEqual(runs.bgRuns.get(hash).p.deletedFiles.map((d) => [d.id, d.name, d.size, d.turn, d.by]), [[a.id, "live.txt", a.bytes, 1, "person"]]);
    assert.equal(JSON.stringify(queue).includes("LIVE-RUN-BODY-19"), false);
});

// --- D20: files.list's attachments reach this browser's own pages, never a hub, and only for an uncovered session ---

test("RED TEAM (delete attached D20): files.list answers the attachments to this browser even from a covered session and from forged command fields, strips them for every hub sender on a covered, throwing or absent cover, and forwards the reader's own refusal", T, async () => {
    const hash = H();
    const gone = deletedRecord({ id: fileId(hash, 1), name: "gone.txt", size: 9, turn: 1 }, Date.UTC(2026, 11, 25, 14, 3));
    const page = { entries: [], count: { attached: 1 }, attachments: { held: [], deleted: [gone] } };
    const make = (cover, over = {}) => {
        const listCalls = [], coverCalls = [];
        const h = handler({
            listFiles: async (...a) => { listCalls.push(a); return over.result ?? { ok: page }; },
            ...(cover === "absent" ? {} : { sessionCovered: async (s) => { coverCalls.push(s); if (cover === "throw") throw new Error("store gone"); return cover; } }),
        }, [hash]);
        return { run: h.run, listCalls, coverCalls };
    };
    const cmd = (extra = {}) => ({ type: "files.list", session: { runtime: "local", hash }, path: "", ...extra });
    const HUB = { via: "hub", scopes: ["view"] };
    // This browser: detail is the sender's, never a field of the command, and a covered session still gets its lists.
    {
        const { run, listCalls, coverCalls } = make(true);
        const r = await run(cmd({ detail: false, sessionCovered: false, mount: undefined }));
        assert.equal(r.ok, true);
        assert.deepEqual(listCalls, [[hash, "", { detail: true }]]);
        assert.deepEqual(coverCalls, [], "a local page's own listing asked the cover");
        assert.deepEqual(r.data.attachments, { held: [], deleted: [gone] });
    }
    // A hub sender: detail false, whatever the command claims, and the cover decides.
    for (const [cover, kept] of [[false, true], [true, false], ["throw", false], ["absent", false]]) {
        const { run, listCalls, coverCalls } = make(cover);
        const r = await run(cmd({ detail: true, sessionCovered: false }), HUB);
        assert.equal(r.ok, true, cover);
        assert.deepEqual(listCalls, [[hash, "", {}]], cover);
        assert.deepEqual(coverCalls, cover === "absent" ? [] : [hash], `${cover}: the cover was asked as the wrong sender`);
        assert.equal("attachments" in r.data, kept, `${cover}: attachments in ${JSON.stringify(r.data)}`);
        assert.deepEqual(r.data.count, { attached: 1 }, cover);
    }
    // Reader failures and refusals pass the way the command answers them.
    for (const [result, code, message] of [
        [{ fail: "not-found", message: "no such directory" }, "not-found", "no such directory"],
        [{ fail: "invalid", message: "not a directory" }, "invalid", "not a directory"],
    ]) {
        const { run } = make(false, { result });
        assert.deepEqual(await run(cmd(), HUB), { ok: false, error: { code, message } });
    }
    for (const result of ["throw", null, "string"]) {
        const h = handler({ listFiles: async () => {
            if (result === "throw") throw new Error("offscreen gone");
            return result;
        } }, [hash]);
        assert.deepEqual(await h.run(cmd(), HUB), { ok: false, error: { code: "unavailable", message: "the session's files could not be read" } }, String(result));
    }
});

// --- ATT: the attachments field of files.list (reader, server, worker rebuild) ---

test("RED TEAM (delete attached ATT-reader): the reader's attachments keep the newest of each list, drop hidden files and partial certainty, mask names without detail, and never pass a deleted record's extras or a foreign by", T, async () => {
    const hash = "s1", AT = Date.UTC(2026, 11, 25, 14, 3);
    const SECRET = "hunter2-correct-horse";
    const forms = [{ find: SECRET, put: "[REDACTED:DB_PASS]" }];
    const mk = (n, turn, name, bytes = n) => ({ id: fileId(hash, n), name, data: `d${n}`, doc: `d${n}`, bytes, sha256: `s${n}`, turn });
    const a1 = mk(1, 1, "alpha.txt", 11), a2 = mk(2, 3, `k-${SECRET}.txt`, 22), a3 = mk(3, 2, "beta.txt", 33);
    const d1 = { id: fileId(hash, 4), name: "gone-a.txt", size: 44, turn: 1, at: AT + 2000, by: "person" };
    const d2 = { id: fileId(hash, 5), name: `k-${SECRET}-gone.txt`, size: 55, turn: 2, at: AT + 3000, by: "person" };
    const w = readerSetup([a1, a2, a3], { hash, forms, deleted: [d1, d2] });
    const shown = await w.reader.attachments(hash, false);
    assert.deepEqual(shown.held, [
        { id: a2.id, name: "k-[REDACTED:DB_PASS].txt", size: 22, turn: 3 },
        { id: a3.id, name: "beta.txt", size: 33, turn: 2 },
        { id: a1.id, name: "alpha.txt", size: 11, turn: 1 },
    ]);
    assert.deepEqual(shown.deleted, [
        { id: d2.id, name: "k-[REDACTED:DB_PASS]-gone.txt", size: 55, turn: 2, at: AT + 3000, by: "person" },
        { id: d1.id, name: "gone-a.txt", size: 44, turn: 1, at: AT + 2000, by: "person" },
    ]);
    assert.equal(shown.partial, undefined);
    assert.equal(JSON.stringify(shown).includes(SECRET), false);
    // Detail: stored names, the same order.
    const detail = await w.reader.attachments(hash, true);
    assert.deepEqual(detail.held.map((f) => f.name), [`k-${SECRET}.txt`, "beta.txt", "alpha.txt"]);
    assert.deepEqual(detail.deleted.map((f) => f.name), [`k-${SECRET}-gone.txt`, "gone-a.txt"]);
    // Hostile record fields are dropped and by is forced to person.
    const hostile = await readerSetup([a1], { hash, forms, deleted: [{ ...d1, by: "someone", path: "/etc/passwd", extra: 1, device: "phone" }] }).reader.attachments(hash, true);
    assert.deepEqual(hostile.deleted, [{ id: d1.id, name: "gone-a.txt", size: 44, turn: 1, at: d1.at, by: "person" }]);
    assert.deepEqual(Object.keys(hostile.deleted[0]).sort(), ["at", "by", "id", "name", "size", "turn"]);
    assert.equal(JSON.stringify(hostile.deleted).includes("passwd"), false);
    // A hide rule on a held file's folder hides it without detail and marks the lists partial; detail lists it.
    const hideHeld = [{ id: "h1", effect: "hide", source: `/files/attached/${a1.id}`, layer: "session" }];
    const wHeldHidden = readerSetup([a1, a2], { hash, forms, entries: hideHeld, deleted: [d1] });
    const hh = await wHeldHidden.reader.attachments(hash, false);
    assert.deepEqual(hh.held.map((f) => f.id), [a2.id]);
    assert.equal(hh.partial, true);
    assert.deepEqual((await wHeldHidden.reader.attachments(hash, true)).held.map((f) => f.id), [a2.id, a1.id]);
    // A hide rule on the only deleted file leaves no deleted list: undefined, partial or not.
    const hideGone = [{ id: "h2", effect: "hide", source: `/files/attached/${d1.id}`, layer: "session" }];
    const wGoneHidden = readerSetup([a1], { hash, forms, entries: hideGone, deleted: [d1] });
    assert.equal(await wGoneHidden.reader.attachments(hash, false), undefined);
    const wGoneFolder = readerSetup([a1], { hash, forms, entries: [{ id: "h3", effect: "hide", source: `/files/attached/${d1.id}/gone-a.txt`, layer: "global" }], deleted: [d1] });
    assert.equal(await wGoneFolder.reader.attachments(hash, false), undefined);
    // The cap: oldest dropped, partial true; exactly the cap is whole.
    const many = Array.from({ length: ATTACHMENTS_MAX + 1 }, (_, i) => mk(i + 1, i + 1, `f${i}.txt`));
    const manyDel = Array.from({ length: ATTACHMENTS_MAX + 1 }, (_, i) => ({ id: fileId(hash, 100 + i), name: `g${i}.txt`, size: i, turn: i, at: AT + i, by: "person" }));
    const capped = await readerSetup(many, { hash, forms, deleted: manyDel }).reader.attachments(hash, true);
    assert.equal(capped.held.length, ATTACHMENTS_MAX);
    assert.equal(capped.deleted.length, ATTACHMENTS_MAX);
    assert.equal(capped.held[0].id, fileId(hash, ATTACHMENTS_MAX + 1), "newest kept first");
    assert.equal(capped.held.at(-1).id, fileId(hash, 2), "the oldest is dropped");
    assert.equal(capped.deleted[0].id, fileId(hash, 100 + ATTACHMENTS_MAX));
    assert.equal(capped.deleted.at(-1).id, fileId(hash, 101));
    assert.equal(capped.partial, true);
    const exact = await readerSetup(many.slice(0, ATTACHMENTS_MAX), { hash, forms, deleted: manyDel.slice(0, ATTACHMENTS_MAX) }).reader.attachments(hash, true);
    assert.equal(exact.held.length, ATTACHMENTS_MAX);
    assert.equal(exact.partial, undefined);
    // A malformed forms list: without detail a name cannot be masked, so the read fails; with detail there is no masking.
    const bad = readerSetup([a1], { hash, forms: [null], deleted: [d1] });
    await assert.rejects(bad.reader.attachments(hash, false));
    assert.deepEqual((await bad.reader.attachments(hash, true)).held.map((f) => f.name), ["alpha.txt"]);
    // Nothing deleted: undefined, even with held files.
    assert.equal(await readerSetup([a1, a2], { hash, forms }).reader.attachments(hash, false), undefined);
});

test("RED TEAM (delete attached ATT-server): the offscreen files.list server forwards detail, rebuilds each row to the listed shape, derives `only` for one-file handle folders on attached/ alone, and includes counts and attachments at the root's first page only", T, async () => {
    const E = (over = {}) => ({ name: "e", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });
    const make = (pages, deps = {}) => {
        const ops = [];
        const ch = {
            session: null, disposed: 0,
            setSession(s) { this.session = s; },
            dispose() { this.disposed++; },
            async opendir(path, opts) {
                ops.push({ path, opts: structuredClone(opts) });
                const p = typeof pages[path] === "function" ? pages[path]() : pages[path];
                if (p instanceof Error) throw p;
                return p ?? { entries: [] };
            },
        };
        const server = filesListServer({ open: () => ch, attachedCount: async () => 0, ...deps });
        return { server, ops, ch };
    };
    // Detail false: no detail reaches the reader, each row has its six fields only, and a cursor means no counts.
    {
        const { server, ops, ch } = make({ "": { entries: [E({ name: "a", realName: "r", hiddenBy: "h", unhide: "remove", evil: 1 })], next: "c2" } });
        const r = await server.list("s1", "", {});
        assert.equal(r.ok.entries.length, 1);
        assert.deepEqual(r.ok.entries[0], { name: "a", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false });
        assert.equal("detail" in ops[0].opts, false);
        assert.equal(r.ok.next, "c2");
        assert.deepEqual(r.ok.count, { attached: 0 });
        assert.equal(r.ok.detail, undefined);
        assert.equal("attachments" in r.ok, false);
        assert.equal(ch.disposed, 1, "the channel was not disposed");
        const r2 = await server.list("s1", "", { cursor: "c1" });
        assert.equal("count" in r2.ok, false, "a later page carried a count");
    }
    // Detail true: the flag is forwarded and each detail field is kept in its shape.
    {
        const entries = [
            E({ name: "n1", realName: "" }),
            E({ name: "n2", realName: "n2" }),
            E({ name: "n3", realName: "stored" }),
            E({ name: "n4", hidden: false, hiddenBy: "r", unhide: "show" }),
            E({ name: "n5", hidden: true, hiddenBy: "r", unhide: "nuke" }),
            E({ name: "n6", hidden: true, hiddenBy: "r", unhide: "remove" }),
            E({ name: "n7", hidden: true, hiddenBy: 7, unhide: "show" }),
        ];
        const { server, ops } = make({ "": { entries } }, { attachedCount: async () => 0 });
        const r = await server.list("s1", "", { detail: true });
        assert.equal(ops[0].opts.detail, true);
        assert.equal(r.ok.detail, true);
        const e = r.ok.entries;
        assert.deepEqual(e.map((x) => x.realName), ["", "n2", "stored", undefined, undefined, undefined, undefined], "the server keeps every string realName as given");
        assert.deepEqual([e[3].hiddenBy, e[3].unhide], [undefined, undefined]);
        assert.deepEqual([e[4].hiddenBy, e[4].unhide], [undefined, undefined]);
        assert.deepEqual([e[5].hiddenBy, e[5].unhide], ["r", "remove"]);
        assert.deepEqual([e[6].hiddenBy, e[6].unhide], [undefined, undefined]);
        assert.equal(e.some((x) => "evil" in x), false);
    }
    // Only: a handle folder on attached/ holding one file with no next page carries that file's six fields and no only.
    {
        const inner = (entries, next) => ({ entries, ...(next !== undefined ? { next } : {}) });
        const pages = {
            attached: { entries: [
                E({ name: "h1", kind: "dir" }),
                E({ name: "h2", kind: "dir" }),
                E({ name: "h3", kind: "dir" }),
                E({ name: "h4", kind: "dir" }),
                E({ name: "f5", kind: "file" }),
            ], next: "more" },
            "attached/h1": inner([E({ name: "only.txt", evil: 1, only: E({ name: "fake" }), realName: "stored" })]),
            "attached/h2": inner([E({ name: "only.txt" })], "n2"),
            "attached/h3": inner([E({ name: "a.txt" }), E({ name: "b.txt" })]),
            "attached/h4": inner([E({ name: "sub", kind: "dir" })]),
        };
        const { server, ops } = make(pages);
        const r = await server.list("s1", "attached", {});
        const [h1, h2, h3, h4, f5] = r.ok.entries;
        assert.deepEqual(h1.only, { name: "only.txt", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false });
        assert.equal("only" in h1.only, false, "a nested only");
        for (const [label, x] of [["h2", h2], ["h3", h3], ["h4", h4], ["f5", f5]]) assert.equal("only" in x, false, label);
        assert.deepEqual(ops.find((o) => o.path === "attached/h1").opts, { limit: 2 });
        assert.deepEqual(ops.filter((o) => o.path !== "attached").map((o) => o.path).sort(), ["attached/h1", "attached/h2", "attached/h3", "attached/h4"], "only a dir on attached/ is looked into");
        const rd = await server.list("s1", "attached", { detail: true });
        assert.equal(rd.ok.entries[0].only.realName, "stored");
        assert.equal(ops.at(-1).opts.detail, true);
    }
    // A non-attached path never looks into a dir and never carries an only a page entry claimed.
    {
        const { server, ops } = make({ agent: { entries: [E({ name: "d", kind: "dir", only: E({ name: "f.txt" }) })] } });
        const r = await server.list("s1", "agent", {});
        assert.equal("only" in r.ok.entries[0], false);
        assert.deepEqual(ops.map((o) => o.path), ["agent"]);
    }
    // Root counts and attachments, the way the server asks its deps.
    {
        const calls = [];
        const both = { held: [{ id: "h1", name: "h.txt", size: 1, turn: 1 }], deleted: [{ id: "d1", name: "d.txt", size: 1, turn: 1, at: 1, by: "person" }] };
        const { server } = make({ "": { entries: [] } }, {
            attachedCount: async () => 2, agentCount: async () => 3,
            attachments: async (s, d) => { calls.push([s, d]); return both; },
        });
        const r = await server.list("s1", "", {});
        assert.deepEqual(r.ok.count, { attached: 2, agent: 3 });
        assert.deepEqual(r.ok.attachments, both);
        assert.deepEqual(calls, [["s1", false]]);
        await server.list("s1", "", { detail: true });
        assert.deepEqual(calls.at(-1), ["s1", true]);
        const cur = await server.list("s1", "", { cursor: "c1" });
        assert.equal(calls.length, 2, "a later page asked the attachments");
        assert.equal("count" in cur.ok, false);
        const att = await server.list("s1", "attached", {});
        assert.equal("attachments" in att.ok, false);
        assert.equal("count" in att.ok, false);
    }
    // Failures: attachedCount's throw is the refusal; agentCount's and attachments' are only omitted.
    {
        const { server } = make({ "": { entries: [] } }, { attachedCount: async () => { throw new Error("x"); } });
        assert.deepEqual(await server.list("s1", "", {}), { fail: "invalid", message: "the directory could not be listed" });
        const a = make({ "": { entries: [] } }, { attachedCount: async () => 2, agentCount: async () => { throw new Error("x"); } });
        assert.deepEqual((await a.server.list("s1", "", {})).ok.count, { attached: 2 });
        const t = make({ "": { entries: [] } }, { attachedCount: async () => 2, attachments: async () => { throw new Error("x"); } });
        assert.equal("attachments" in (await t.server.list("s1", "", {})).ok, false);
        const u = make({ "": { entries: [] } }, { attachedCount: async () => 2, attachments: async () => undefined });
        assert.equal("attachments" in (await u.server.list("s1", "", {})).ok, false);
    }
    // Refusals from the reader and the argument checks.
    {
        const enoent = Object.assign(new Error("x"), { code: "ENOENT" });
        const { server } = make({ "": enoent });
        assert.deepEqual(await server.list("s1", "", {}), { fail: "not-found", message: "no such directory" });
        assert.deepEqual(await server.list("", "", {}), { fail: "invalid", message: "no session" });
        assert.deepEqual(await server.list("s1", "", { cursor: 5 }), { fail: "invalid", message: "the cursor or the page size is not one this runtime gave" });
        assert.deepEqual(await server.list("s1", "", { limit: 0 }), { fail: "invalid", message: `limit is a whole number from 1 to 500` });
    }
});

test("RED TEAM (delete attached ATT-worker): the worker rebuilds a files.list answer field by field, forwards detail only when true, drops a bad attachment or entry with partial certainty, and refuses any answer that is not the server's shape", T, async () => {
    const hash = "s1";
    const E = (over = {}) => ({ name: "e", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });
    const sent = [];
    const run = (ok, path = "", opts = {}) => listSessionFiles(hash, path, opts, { send: async (m) => { sent.push(m); return typeof ok === "function" ? ok(m) : ok; } });
    // The message the worker sends: detail only when true, and the cursor/limit passed through.
    sent.length = 0;
    await run({ ok: { entries: [] } }, "", { detail: false });
    assert.deepEqual(sent[0], { type: "FILES_LIST", session: hash, path: "" });
    assert.equal("detail" in sent[0], false);
    await run({ ok: { entries: [] } }, "agent", { cursor: "c1", limit: 5, detail: true });
    assert.deepEqual(sent[1], { type: "FILES_LIST", session: hash, path: "agent", cursor: "c1", limit: 5, detail: true });
    // Top-level extras and entry extras never pass; detail false strips every detail field.
    {
        const r = await run({ ok: { entries: [E({ name: "a", realName: "r", hiddenBy: "h", unhide: "remove", evil: 1 })], next: "c2", count: { attached: 1, agent: 2 }, evil: 1, attachments: { held: [], deleted: [{ id: "d", name: "d", size: 1, turn: 1, at: 1, by: "person" }] } } }, "", {});
        assert.deepEqual(Object.keys(r.ok).sort(), ["attachments", "count", "entries", "next"]);
        assert.deepEqual(r.ok.entries[0], { name: "a", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false });
        assert.deepEqual(r.ok.count, { attached: 1, agent: 2 });
        assert.equal("evil" in r.ok, false);
        const stripped = await run({ ok: { entries: [], attachments: { held: [], deleted: [{ id: "d", name: "d", size: 1, turn: 1, at: 1, by: "person" }] } } }, "attached", { detail: true });
        assert.equal("attachments" in stripped.ok, false, "attachments on a page past the root");
    }
    // Detail true: realName kept only nonempty and different from the shown name; hiddenBy/unhide only hidden and valid.
    {
        const entries = [
            E({ name: "n1", realName: "" }),
            E({ name: "n2", realName: "n2" }),
            E({ name: "n3", realName: "stored" }),
            E({ name: "n4", hidden: false, hiddenBy: "r", unhide: "show" }),
            E({ name: "n5", hidden: true, hiddenBy: "r", unhide: "nuke" }),
            E({ name: "n6", hidden: true, hiddenBy: "r", unhide: "show" }),
            E({ name: "n7", hidden: true, hiddenBy: 7, unhide: "remove" }),
        ];
        const r = await run({ ok: { entries } }, "", { detail: true });
        assert.equal(r.ok.detail, true);
        const e = r.ok.entries;
        assert.deepEqual(e.map((x) => x.realName), [undefined, undefined, "stored", undefined, undefined, undefined, undefined]);
        assert.deepEqual([e[3].hiddenBy, e[3].unhide], [undefined, undefined]);
        assert.deepEqual([e[4].hiddenBy, e[4].unhide], [undefined, undefined]);
        assert.deepEqual([e[5].hiddenBy, e[5].unhide], ["r", "show"]);
        assert.deepEqual([e[6].hiddenBy, e[6].unhide], [undefined, undefined]);
    }
    // Only is rebuilt for a dir on attached/ whose only is a file entry, and dropped in every other shape.
    {
        const onlyFile = E({ name: "only.txt", realName: "stored", evil: 1, only: E({ name: "fake" }) });
        const okAt = (path, e, detail = false) => ({ ok: { entries: [e], ...(detail ? { detail: true } : {}) } });
        const good = await run(okAt("attached", E({ name: "h1", kind: "dir", only: onlyFile })), "attached", {});
        assert.deepEqual(good.ok.entries[0].only, { name: "only.txt", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false });
        assert.equal("only" in good.ok.entries[0].only, false);
        const goodD = await run(okAt("attached", E({ name: "h1", kind: "dir", only: onlyFile }), true), "attached", { detail: true });
        assert.equal(goodD.ok.entries[0].only.realName, "stored");
        for (const [label, path, e] of [
            ["root", "", E({ name: "h1", kind: "dir", only: onlyFile })],
            ["file", "attached", E({ name: "h1", kind: "file", only: onlyFile })],
            ["dir only", "attached", E({ name: "h1", kind: "dir", only: E({ name: "sub", kind: "dir" }) })],
            ["bad only", "attached", E({ name: "h1", kind: "dir", only: { name: "x", kind: "file" } })],
        ]) {
            const r = await run(okAt(path, e), path, {});
            assert.equal("only" in r.ok.entries[0], false, label);
            assert.equal(r.ok.entries[0].name, "h1", `${label}: the folder was dropped`);
        }
    }
    // Attachments: a rebuilt shape, bad items dropped with partial, by forced to person, the cap sets partial.
    {
        const heldOk = { id: "h1", name: "h.txt", size: 1, turn: 1, evil: 1 };
        const delOk = { id: "d1", name: "d.txt", size: 9, turn: 1, at: 1000, by: "person", evil: 1 };
        const r = await run({ ok: { entries: [], attachments: { held: [heldOk], deleted: [delOk] } } }, "", {});
        assert.deepEqual(r.ok.attachments, { held: [{ id: "h1", name: "h.txt", size: 1, turn: 1 }], deleted: [{ id: "d1", name: "d.txt", size: 9, turn: 1, at: 1000, by: "person" }] });
        assert.equal("partial" in r.ok.attachments, false);
        const badDeleted = [
            delOk,
            { id: "d2", name: "bad-size", size: NaN, turn: 1, at: 1, by: "person" },
            { id: "d3", name: "bad-turn", size: 1, turn: 1.5, at: 1, by: "person" },
            { id: "d4", name: "bad-at-inf", size: 1, turn: 1, at: Infinity, by: "person" },
            { id: "d5", name: "bad-at-big", size: 1, turn: 1, at: 9e15, by: "person" },
            { id: "d6", name: "bad-by", size: 1, turn: 1, at: 1, by: "hub" },
            { id: "d7", name: "bad-at-str", size: 1, turn: 1, at: "1", by: "person" },
            null, "x",
        ];
        const b = await run({ ok: { entries: [], attachments: { held: [heldOk, { id: "h2", name: "bad", size: "1", turn: 1 }], deleted: badDeleted } } }, "", {});
        assert.deepEqual(b.ok.attachments.held, [{ id: "h1", name: "h.txt", size: 1, turn: 1 }]);
        assert.deepEqual(b.ok.attachments.deleted, [{ id: "d1", name: "d.txt", size: 9, turn: 1, at: 1000, by: "person" }]);
        assert.equal(b.ok.attachments.partial, true);
        // Cap: the first ATTACHMENTS_MAX of each list, partial true.
        const manyHeld = Array.from({ length: ATTACHMENTS_MAX + 1 }, (_, i) => ({ id: `h${i}`, name: `h${i}`, size: i, turn: i }));
        const manyDel = Array.from({ length: ATTACHMENTS_MAX + 1 }, (_, i) => ({ id: `d${i}`, name: `d${i}`, size: i, turn: i, at: 1000 + i, by: "person" }));
        const c = await run({ ok: { entries: [], attachments: { held: manyHeld, deleted: manyDel } } }, "", {});
        assert.equal(c.ok.attachments.held.length, ATTACHMENTS_MAX);
        assert.equal(c.ok.attachments.deleted.length, ATTACHMENTS_MAX);
        assert.equal(c.ok.attachments.held[0].id, "h0");
        assert.equal(c.ok.attachments.deleted[0].id, "d0");
        assert.equal(c.ok.attachments.partial, true);
        // A forged partial passes; a non-true partial is ignored when the lists are whole.
        const pTrue = await run({ ok: { entries: [], attachments: { held: [heldOk], deleted: [delOk], partial: true } } }, "", {});
        assert.equal(pTrue.ok.attachments.partial, true);
        const pYes = await run({ ok: { entries: [], attachments: { held: [heldOk], deleted: [delOk], partial: "yes" } } }, "", {});
        assert.equal("partial" in pYes.ok.attachments, false);
        // Shapes without a deleted list, without array held, or with no deleted file leave the field out.
        for (const [label, att] of [
            ["no deleted", { held: [heldOk], deleted: [] }],
            ["no held array", { held: "x", deleted: [delOk] }],
            ["not object", "x"],
            ["no arrays", {}],
        ]) {
            const r2 = await run({ ok: { entries: [], attachments: att } }, "", {});
            assert.equal("attachments" in r2.ok, false, label);
        }
    }
    // Refusals pass only the two kinds with a string message; anything else is no listing.
    assert.deepEqual(await run({ fail: "invalid", message: "bad page" }), { fail: "invalid", message: "bad page" });
    assert.deepEqual(await run({ fail: "not-found", message: "no such directory" }), { fail: "not-found", message: "no such directory" });
    for (const [label, bad] of [
        ["unavailable", { fail: "unavailable", message: "x" }],
        ["invalid non-string", { fail: "invalid", message: 7 }],
        ["ok not page", { ok: { entries: "x" } }],
        ["entry missing fields", { ok: { entries: [{ name: "a" }] } }],
        ["ok next number", { ok: { entries: [], next: 5 } }],
        ["ok count bad", { ok: { entries: [], count: { attached: "1" } } }],
        ["null", null],
        ["empty", {}],
    ]) {
        await assert.rejects(run(bad), (e) => e instanceof Error && e.message === "the offscreen document gave no listing", label);
    }
});

// --- FileShelf.fault: what a model is told when a reference names no attached file ---

test("RED TEAM (delete attached FileShelf.fault): a reference naming no attached file lists the held files with their shown names only and never a secret or the deleted record, a name two files share is refused listing both, and a name-looking unquoted reference is told to quote it", T, async () => {
    const hash = "abcdef", AT = Date.UTC(2026, 11, 25, 14, 3);
    const mk = (n, name, turn, lines, sha) => ({ id: fileId(hash, n), name, type: "text/plain", bytes: lines * 4, lines, pages: 0, read: 0, turn, doc: `d${n}`, data: `d${n}`, sha256: sha, chars: lines * 4, figures: [], scans: [] });
    const f1 = mk(0, "a.txt", 1, 1, "aa"), f2 = mk(1, `${SECRET}.txt`, 2, 4, "bb"), f3 = mk(2, 'a"b.txt', 3, 2, "cc");
    const rec = deletedRecord({ id: fileId(hash, 3), name: "deleted-name.txt", bytes: 9, turn: 4 }, AT);
    const shelf = new FileShelf();
    for (const f of [f1, f2, f3]) shelf.note(f);
    shelf.noteDeleted(rec);
    // Closed: the id alone, never the stored name, the deleted record or a byte.
    const closed = shelf.resolve("@file:ghost").error;
    assert.equal(closed, [
        "MemoryFault: '@file:ghost' is not a file attached to this session.",
        "Attached files:",
        `  - ${fileRef(f1)} (1 line, turn 1)`,
        `  - ${fileRef(f2)} (4 lines, turn 2)`,
        `  - ${fileRef(f3)} (2 lines, turn 3)`,
    ].join("\n"));
    assert.equal(closed.includes(SECRET), false);
    assert.equal(closed.includes("deleted-name"), false);
    // Open: each held name as shown, masked where a secret is in it.
    const open = new FileShelf();
    for (const f of [f1, f2, f3]) open.note(f);
    open.noteDeleted(rec);
    open.nameShown = (n) => maskName(n, [{ find: SECRET, put: "[REDACTED:KEY]" }]);
    const shownFault = open.resolve("@file:ghost").error;
    assert.equal(shownFault, [
        "MemoryFault: '@file:ghost' is not a file attached to this session.",
        "Attached files:",
        `  - ${fileRef(f1)} "a.txt" (1 line, turn 1)`,
        `  - ${fileRef(f2)} "[REDACTED:KEY].txt" (4 lines, turn 2)`,
        `  - ${fileRef(f3)} "a\\"b.txt" (2 lines, turn 3)`,
    ].join("\n"));
    assert.equal(shownFault.includes(SECRET), false);
    // An empty shelf with a deleted record only: no list, no deleted name.
    const empty = new FileShelf();
    empty.noteDeleted(rec);
    assert.equal(empty.resolve("@file:ghost").error, "MemoryFault: '@file:ghost' is not a file attached to this session.\nThe person has attached no file here.");
    assert.equal(empty.resolve("@file:ghost").error.includes("deleted-name"), false);
    // Two files sharing a name: refused, listing both with their ids and sizes, never resolved to one.
    const dup = new FileShelf();
    const d1 = mk(4, "dup.txt", 1, 1, "dd"), d2 = mk(5, "dup.txt", 2, 4, "ee");
    dup.note(d1); dup.note(d2);
    assert.equal(dup.resolve('"dup.txt"').error, [
        `2 attached files are named "dup.txt":`,
        `  - ${fileRef(d1)} (1 line, attached in turn 1)`,
        `  - ${fileRef(d2)} (4 lines, attached in turn 2)`,
        "Read one by its id, or ask the person which one they meant.",
    ].join("\n"));
    // A name with a quote must be quoted when referenced unquoted; quoting it resolves.
    assert.equal(shelf.resolve('@file:a"b.txt').error, `'@file:a"b.txt' is a file NAME, and a name must be quoted: @file:"a\\"b.txt", or by id ${fileRef(f3)}.`);
    assert.equal(shelf.resolve('@file:"a\\"b.txt"').file, f3);
    // Deleted by id, by stored quoted name and by shown quoted name: the deleted sentence with the shown name only.
    const delShelf = new FileShelf();
    delShelf.nameShown = (n) => maskName(n, [{ find: SECRET, put: "[REDACTED:KEY]" }]);
    const dr = deletedRecord({ id: fileId(hash, 6), name: `k-${SECRET}.txt`, bytes: 9, turn: 1 }, AT);
    delShelf.noteDeleted(dr);
    const shown = "k-[REDACTED:KEY].txt";
    for (const ref of [dr.id, fileRef(dr), `"k-${SECRET}.txt"`, `"${shown}"`]) {
        const r = delShelf.resolve(ref);
        assert.equal(r.deleted, true, ref);
        assert.equal(r.error, deletedSaid(dr, shown), ref);
        assert.equal(r.error.includes(SECRET), false, ref);
    }
    const shut = new FileShelf();
    shut.noteDeleted(dr);
    const rClosed = shut.resolve(dr.id);
    assert.equal(rClosed.error, `${fileRef(dr)} was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.`);
    assert.equal(rClosed.error.includes(SECRET), false);
});

// --- R1: a failed journal write answers failure and changes nothing ---

test("RED TEAM (delete attached R1): a failed journal write answers unavailable, changes nothing and queues no line, and the next delete works", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt", "R1-BYTES");
    const p = hold(hash, [a]);
    fails.journal = true;
    let lines;
    try {
        lines = await live(hash, async () => assert.deepEqual(await del(hash, a), { fail: "unavailable", message: S.unavailable }));
    } finally { fails.journal = false; }
    assert.deepEqual(lines, []);
    assert.deepEqual([await listed(hash), p.deletedFiles], [[a.id], undefined]);
    assert.deepEqual([await has(a), await textOf(a.data)], [[true, true], "R1-BYTES"]);
    assert.deepEqual(openFor(hash), []);
    // Control: after the storage is back, the same delete works.
    assert.deepEqual(await del(hash, a), OK);
    assert.deepEqual([await listed(hash), await has(a)], [[], [false, false]]);
});

// --- R2: a stop after any step finishes at the next worker start ---

async function savedRun(hash, files) {
    store.putSummary({ id: { runtime: "local", hash }, kind: "agent", status: "done", createdTs: Date.now(), lastTs: Date.now(), pendingApprovals: 0, saved: true, task: "t" });
    store.putHistory(hash, { kind: "agent", messages: [{ role: "user", content: "hi" }], payload: payload(hash, files) });
    await store.flush();
}
const freshStore = () => new SessionStore(indexedDbBackend(sessions), {
    flushMs: 60_000,
    payloadRead: async (h, p) => { assert.ok(await journal.fileDeletesReady()); return journal.withDeletes(h, p); },
});
const entryOf = (hash, f) => ({ session: hash, record: deletedRecord(f, 123456), keys: [...new Set([f.data, f.doc])] });

test("RED TEAM (delete attached R2): a stop right after the journal write, and between each pair of copies, ends with the file deleted everywhere at the next worker start", T, async () => {
    for (const stage of ["journal", "memory", "snapshot", "payload"]) {
        const hash = H(), a = await attach(hash, 1, "a.txt", `R2-${stage}`);
        runs.sessionTokens(hash);
        const p = hold(hash, [a]);
        await savedRun(hash, [a]);
        const e = entryOf(hash, a);
        await journal.openFileDelete(e, () => {});
        if (stage === "memory" || stage === "snapshot" || stage === "payload") runs.dropFileFromMemory(hash, e.record);
        if (stage === "snapshot" || stage === "payload") await runs.dropFileFromSnapshot(hash, e.record);
        if (stage === "payload") await store.rewritePayload(hash, (q) => journal.withoutFile(q, e.record));
        // The stop left an open entry; the next worker start carries it through.
        await finishOpenFileDeletes();
        assert.deepEqual(openFor(hash), [], stage);
        assert.equal(runs.bgRuns.get(hash).p.files.some((f) => f.id === a.id), false, stage);
        assert.equal(runs.bgRuns.get(hash).p.deletedFiles.some((d) => d.id === a.id), true, stage);
        assert.equal((local[`ml_bgrun_${hash}`].p.files ?? []).some((f) => f.id === a.id), false, stage);
        assert.equal((local[`ml_bgrun_${hash}`].p.deletedFiles ?? []).some((d) => d.id === a.id), true, stage);
        const read = await freshStore().payload(hash);
        assert.equal((read.files ?? []).some((f) => f.id === a.id), false, stage);
        assert.equal((read.deletedFiles ?? []).some((d) => d.id === a.id), true, stage);
        assert.deepEqual([await listed(hash), await has(a)].map((x) => x), [[], [false, false]], stage);
        await assert.rejects(values.get(a.data), (err) => err.message.includes("held a file the person deleted"), stage);
        // The housekeeping line names the session and the file's id, never its name.
        const resumed = (await housekeeping.all()).filter((e) => e.kind === "delete-resumed" && e.key === hash);
        assert.equal(resumed.length, 1, stage);
        assert.equal(resumed[0].detail.file, a.id, stage);
        assert.equal(JSON.stringify(resumed).includes("a.txt"), false, stage);
    }
});

// --- R3: a resume and an archive move with an entry still open ---

test("RED TEAM (delete attached R3): a resume and an archive move with an entry open read the file deleted and the record present", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt", "R3-BYTES");
    hold(hash, [a]);
    await savedRun(hash, [a]);
    const e = entryOf(hash, a);
    await journal.openFileDelete(e, () => {});
    const resumed = await freshStore().payload(hash);
    assert.equal((resumed.files ?? []).some((f) => f.id === a.id), false);
    assert.deepEqual((resumed.deletedFiles ?? []).map((d) => d.id), [a.id]);
    // The saved history read (the archive move's and the sidebar's path) applies the open entry too.
    const hist = await store.history(hash);
    assert.equal((hist.payload.files ?? []).some((f) => f.id === a.id), false);
    assert.deepEqual((hist.payload.deletedFiles ?? []).map((d) => [d.id, d.name]), [[a.id, "a.txt"]]);
    // A real archive move over a fresh store copies the history with the record and no file.
    const idb = new IDBFactory();
    const moved = [], on = { v: false };
    const st = new SessionStore(indexedDbBackend(idb), {
        flushMs: 60_000, now: () => 1_000_000_000, retainMs: () => (on.v ? 1000 : 0),
        archive: { enabled: () => on.v, move: async (_row, _events, h) => { moved.push(h); } },
        payloadRead: async (h, q) => journal.withDeletes(h, q),
    });
    await st.open();
    const h2 = H(), b = await attach(h2, 1, "b.txt", "R3-ARCHIVE");
    st.putSummary({ id: { runtime: "local", hash: h2 }, kind: "agent", status: "done", createdTs: 1, lastTs: 1, pendingApprovals: 0, saved: true, task: "t" });
    st.putHistory(h2, { kind: "agent", messages: [{ role: "user", content: "hi" }], payload: payload(h2, [b]) });
    await st.flush();
    const e2 = entryOf(h2, b);
    await journal.openFileDelete(e2, () => {});
    on.v = true;
    try {
        assert.deepEqual(await st.sweep(), [h2]);
        assert.equal((moved[0].payload.files ?? []).some((f) => f.id === b.id), false);
        assert.deepEqual((moved[0].payload.deletedFiles ?? []).map((d) => d.id), [b.id]);
    } finally {
        await journal.closeFileDelete(e2);
    }
    await finishOpenFileDeletes();
    assert.deepEqual(openFor(hash), []);
    assert.deepEqual(await has(a), [false, false]);
});

// --- R4: replaying the finish changes nothing more ---

test("RED TEAM (delete attached R4): a replay of a finished delete, by finishFileDelete or the next worker start, changes nothing more", T, async () => {
    const hash = H(), a = await attach(hash, 1, "a.txt", "R4-BYTES");
    hold(hash, [a]);
    await savedRun(hash, [a]);
    const e = entryOf(hash, a);
    await journal.openFileDelete(e, () => {});
    await finishOpenFileDeletes();
    const once = [structuredClone(local[`ml_bgrun_${hash}`]), structuredClone(local.ml_file_deletes), structuredClone(await freshStore().payload(hash)), await rowKeys()];
    await finishOpenFileDeletes();
    await finishFileDelete(e);
    const twice = [local[`ml_bgrun_${hash}`], local.ml_file_deletes, await freshStore().payload(hash), await rowKeys()];
    assert.deepEqual(twice, once);
    assert.deepEqual(await has(a), [false, false]);
});

// --- R5: deleting the session drops an open entry and its bytes ---

test("RED TEAM (delete attached R5): a session deleted with an entry open leaves no entry and no bytes, and another session's entry stays", T, async () => {
    const A = H(), B = H();
    const a = await attach(A, 1, "a.txt", "R5-A"), b = await attach(B, 1, "b.txt", "R5-B");
    hold(A, [a]); hold(B, [b]);
    const eA = entryOf(A, a), eB = entryOf(B, b);
    await journal.openFileDelete(eA, () => {});
    await journal.openFileDelete(eB, () => {});
    const keys = await journal.forgetFileDeletes(A);
    await releaseFileKeys(A, keys);
    assert.deepEqual(openFor(A), []);
    assert.deepEqual(openFor(B), [b.id]);
    assert.equal((local.ml_file_deletes ?? []).some((e) => e.session === A), false);
    assert.deepEqual(await has(a), [false, false]);
    await assert.rejects(values.get(a.data), (err) => err.message === `the stored value ${a.data} held a file the person deleted, so it cannot be read again.`);
    // B's bytes and entry are untouched.
    assert.deepEqual(await has(b), [true, true]);
    assert.equal(await textOf(b.data), "R5-B");
    await journal.closeFileDelete(eB);
});

// --- R6: a blob another session holds stays through a half-open entry ---

test("RED TEAM (delete attached R6): a blob another session holds stays when the first session's delete is stopped and resumed", T, async () => {
    const A = H(), B = H();
    const text = "R6-SHARED";
    const data = await values.put(new Blob([text]), { format: "bytes", session: A, held: true });
    assert.equal(await values.claim(data.key, B), true);
    const fA = { id: fileId(A, 1), name: "a.txt", type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: data.key, doc: data.key };
    const fB = { ...fA, id: fileId(B, 1) };
    hold(A, [fA]); hold(B, [fB]);
    const e = entryOf(A, fA);
    await journal.openFileDelete(e, () => runs.dropFileFromMemory(A, e.record));
    await finishOpenFileDeletes();
    assert.deepEqual(openFor(A), []);
    assert.equal(await textOf(data.key), text, "B's bytes stayed");
    assert.equal((await values.rows()).some((r) => r.key === data.key), true);
    assert.deepEqual(await listed(B), [fB.id]);
    assert.equal(runs.sessionTokens(B).files.resolve(fB.id).file?.id, fB.id);
});

// --- R7: a read sent before the journal write resolves gets the file; one after it gets deleted ---

test("RED TEAM (delete attached R7): a pointer read sent before the journal write resolves gets the file, one sent after it and before the copies are done gets the deleted answer, and after a failed write both get the file", T, async () => {
    // Before the write resolves: still the file.
    const hash = H(), a = await attach(hash, 1, "a.txt", "R7-BYTES");
    hold(hash, [a]);
    assert.deepEqual(await listed(hash), [a.id]);
    let release; ctl.journalGate = new Promise((r) => { release = r; });
    let seen; ctl.setSeen = () => { seen = true; };
    const delP = del(hash, a);
    for (let i = 0; i < 200 && !seen; i++) await new Promise((r) => setTimeout(r, 1));
    assert.ok(seen, "the journal write started");
    // The write is pending: the file is still there and answers as held.
    const shelf = runs.sessionTokens(hash).files;
    assert.equal(shelf.resolve(a.id).file?.id, a.id, "read before the write resolved lost the file");
    assert.deepEqual(await listed(hash), [a.id]);
    // Hold the stored-copy rewrite after step 2.
    let releaseCopies; let copySeen; const copiesGate = new Promise((r) => { releaseCopies = r; });
    const realRewrite = store.rewritePayload.bind(store);
    let rewriteOnce = true;
    store.rewritePayload = async (h, next) => { if (h === hash && rewriteOnce) { rewriteOnce = false; copySeen?.(); await copiesGate; } return realRewrite(h, next); };
    ctl.journalGate = null; ctl.setSeen = null;
    release();
    for (let i = 0; i < 500 && !copySeen; i++) await new Promise((r) => setTimeout(r, 1));
    // After the write landed and step 2 ran, before the stored copies are done: deleted answer.
    await scrub.warmShownNames();
    assert.equal(shelf.resolve(a.id).deleted, true, "read after the write resolved still got the file");
    assert.equal(shelf.resolve(a.id).error, deletedSaid(runs.bgRuns.get(hash).p.deletedFiles[0], "a.txt"));
    assert.deepEqual(await listed(hash), []);
    releaseCopies();
    assert.deepEqual(await delP, OK);
    store.rewritePayload = realRewrite;
    await assert.rejects(values.get(a.data), (e) => e.message.includes("held a file the person deleted"));

    // A failed write: both the pending read and the read after the failure get the file.
    const h2 = H(), b = await attach(h2, 1, "b.txt", "R7-FAIL-BYTES");
    hold(h2, [b]);
    fails.journal = true;
    let release2; ctl.journalGate = new Promise((r) => { release2 = r; });
    let seen2; ctl.setSeen = () => { seen2 = true; };
    const del2 = del(h2, b);
    for (let i = 0; i < 200 && !seen2; i++) await new Promise((r) => setTimeout(r, 1));
    assert.equal(runs.sessionTokens(h2).files.resolve(b.id).file?.id, b.id, "pending failed write lost the file");
    ctl.journalGate = null; ctl.setSeen = null;
    release2();
    assert.deepEqual(await del2, { fail: "unavailable", message: S.unavailable });
    fails.journal = false;
    assert.equal(runs.sessionTokens(h2).files.resolve(b.id).file?.id, b.id, "after a failed write the file is gone");
    assert.deepEqual(await listed(h2), [b.id]);
    assert.equal(await textOf(b.data), "R7-FAIL-BYTES");
});
