// redteam-files-edit-harness.mjs — the in-process worker behind the files-edit red-team rows (docs/spec/FILE_MANAGE.md,
// "The `files-edit` consumer"): the policy store, the delete journal, the value store, an attached file's bytes and the
// reader channel, on fake-indexeddb, with a chrome.storage mock whose journal write can be held open.
// guards: a model's delete under attached/ is an ordinary policy consumer's call; every row reaches it through the real
// worker code, never through a seam of its own.
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const { IDBFactory, IDBKeyRange } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
globalThis.indexedDB = new IDBFactory();

/** A global `files-edit` row as storage may hold it, written by hand: a fresh read of the store keeps it. */
export const GLOBAL_ROW = { id: "g-files-edit-1", consumer: "files-edit", effect: "allow", source: "(c) => true", label: "global allow", scope: "global", origin: "person", created: 1 };
export const TOKEN = "0123456789abcdef0123456789abcdef";
export const local = { ml_secret_registry: [], ml_policies_global: [] };
export const session = { ml_sessions_browser_seen: true, ml_browser_token: TOKEN };
export const fails = { journal: false, secrets: false };
export const ctl = { journalGates: [], journalWrites: [], setSeen: null, secretsGate: null, secretsSeen: null };
const area = (store) => ({
    get: async (keys) => {
        if (keys == null) return structuredClone(store);
        const defaults = typeof keys === "object" && !Array.isArray(keys) ? keys : {};
        if (fails.secrets && "apiKey" in defaults) throw new Error("storage.sync unavailable");
        if ("apiKey" in defaults) { ctl.secretsSeen?.(); if (ctl.secretsGate) await ctl.secretsGate; }
        const list = typeof keys === "string" ? [keys] : Array.isArray(keys) ? keys : Object.keys(keys);
        return structuredClone({ ...defaults, ...Object.fromEntries(list.filter((k) => k in store).map((k) => [k, store[k]])) });
    },
    set: async (o) => {
        if (store === local && "ml_file_deletes" in o) {
            ctl.setSeen?.();
            const gate = ctl.journalGates.shift();
            if (gate) await gate;
            if (fails.journal) throw new Error("quota");
            ctl.journalWrites.push(structuredClone(o.ml_file_deletes));
        }
        Object.assign(store, structuredClone(o));
    },
    remove: async (keys) => { for (const k of [keys].flat()) delete store[k]; },
});
const sync = {};
const listeners = [];
export const sentMessages = [];
globalThis.chrome = {
    storage: { local: area(local), session: area(session), sync: area(sync), onChanged: { addListener: (f) => listeners.push(f) } },
    runtime: { getManifest: () => ({ version: "1" }), getURL: (p) => `chrome-extension://x/${p}`, id: "x", sendMessage: async (m) => { sentMessages.push(m); return {}; } },
};

// Imported once the storage mock stands: the policy store reads storage on load.
const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");
const { RangedReader } = await import("../src/session/ranged-reader.ts");
const { AgentFiles } = await import("../src/session/agent-files.ts");
const { fsServer } = await import("../src/session/fs-serve.ts");
const { fsCallFor } = await import("../src/sw/sw-fs-call.ts");
const { isoServer } = await import("../src/sw/iso-channel.ts");
const { mlFs } = await import("../src/ml/ml-fs.ts");
const { fileId, cleanFileName } = await import("../src/pointers/file-pointer.ts");
const { ValueStore } = await import("../src/pointers/value-store.ts");
const { resolveHidden } = await import("../src/files-hide.ts");
const { snapshotOf } = await import("./hide-snapshot.mjs");
/** What a browser change looks like to the worker modules. */
export const fireChange = (changes, areaName = "local") => { for (const f of listeners) f(changes, areaName); };
/** Set the privacy switch as the person's toggle does, and tell the worker. */
export function setPrivacy(state) {
    if (state === undefined) delete local.privacyMode; else local.privacyMode = structuredClone(state);
    fireChange({ privacyMode: { newValue: state === undefined ? undefined : structuredClone(state) } }, "local");
}

export const P = await import("../src/sw/sw-policies.ts");
export const manage = await import("../src/sw/sw-files-manage.ts");
export const runs = await import("../src/sw/sw-runs.ts");
export const journal = await import("../src/sw/sw-file-deletes.ts");
export const policyValid = await import("../src/sw/policy-valid.ts");
export const backupInventory = await import("../src/backup/backup-inventory.ts");
export const { recordRunLog, runLog } = await import("../src/sw/sw-run-log.ts");
export const { setSavedPayloadSource, savedOrHeldFiles } = await import("../src/sw/sw-python.ts");
export const { sessionFakeForms } = await import("../src/sw/sw-fake-key.ts");
await P.policiesReady;

const sessions = new IDBFactory();
const store = new SessionStore(indexedDbBackend(sessions), {
    flushMs: 60_000,
    payloadRead: async (h, p) => { assert.ok(await journal.fileDeletesReady()); return journal.withDeletes(h, p); },
});
await store.open();
manage.setFileDeleteStore(store);
setSavedPayloadSource(async (h) => store.payload(h));
export const values = new ValueStore({ budgetBytes: () => Number.POSITIVE_INFINITY, idb: globalThis.indexedDB });

let hashN = 0;
/** A fresh session/run hash for one test. */
export const H = () => `e1${String(++hashN).padStart(6, "0")}`;

/** An attached file of `hash`: two held rows, the bytes and the read document. */
export async function attach(hash, n, name, text = `${hash} ${n} bytes`) {
    const data = await values.put(new Blob([text]), { format: "bytes", session: hash, held: true });
    const doc = await values.put(new Blob([`${text} read`]), { format: "paged", session: hash, held: true });
    return { id: fileId(hash, n), name: cleanFileName(name), type: "text/plain", sha256: data.blob, bytes: text.length, lines: 1, pages: 0, read: 0, turn: 1, chars: text.length, figures: [], scans: 0, data: data.key, doc: doc.key };
}
/** A run this worker holds, with its stored snapshot. */
export function hold(hash, files, tabId = 1) {
    const p = { runId: hash, task: "t", systemPrompt: "S", builtBy: "worker", crossPage: false, tools: [], files };
    runs.bgRuns.set(hash, { p, tabId, messages: [] });
    local[`ml_bgrun_${hash}`] = structuredClone({ p, tabId, messages: [], version: "1", ts: Date.now(), browser: TOKEN });
    return p;
}
export const att = (hash, f, name = f.name) => `attached/${f.id}/${name}`;
export const ABS = (hash, f, name = f.name) => `/files/attached/${f.id}/${name}`;
export const rowKeys = async () => (await values.rows()).map((r) => r.key);
export const has = async (f) => { const keys = await rowKeys(); return [keys.includes(f.data), keys.includes(f.doc)]; };
export const textOf = async (key) => (await values.get(key)).blob.text();
export const openFor = (hash) => (local.ml_file_deletes ?? []).filter((e) => e.session === hash).map((e) => e.record.id);
/** The ids of the files the run's snapshot records as deleted. */
export const deletedOf = (hash) => (runs.bgRuns.get(hash)?.p.deletedFiles ?? []).map((d) => d.id);
export const listed = async (hash) => (await savedOrHeldFiles(hash)).map((f) => f.id);

/** A `files-edit` run row, as `addRunPolicy` stores it. */
export function grant(runId, effect = "allow", source = "(c) => true", label = "grant") {
    return P.addRunPolicy(runId, { consumer: "files-edit", effect, source, label, origin: "proposed" });
}
/** `deleteAttachedForRun`, refusing loudly when the seam is missing. No caller: code with no step to ask on. */
export async function del(runId, path, deleted = 0, caller) {
    assert.equal(typeof manage.deleteAttachedForRun, "function", "seam S2: src/sw/sw-files-manage.ts exports deleteAttachedForRun(runId, path, call)");
    return manage.deleteAttachedForRun(runId, path, { deleted, ...(caller ? { caller } : {}) });
}
/** The `files-edit` judgement of a delete over `facts`, through the one judge every consumer calls. */
export function judge(runId, facts) {
    assert.equal(typeof P.judgeCall, "function", "seam S1: src/sw/sw-policies.ts exports judgeCall(runId, consumer, facts)");
    assert.equal(typeof P.filesEditFacts, "function", "seam S1: src/sw/sw-policies.ts exports filesEditFacts(facts)");
    return P.judgeCall(runId, "files-edit", P.filesEditFacts(facts));
}
/** A fresh policy store reading storage as it is now. */
let reloadN = 0;
export async function reloadPolicies() {
    const { resetStateRegistry } = await import("../src/state-registry.ts");
    resetStateRegistry();
    const R = await import(`../src/sw/sw-policies.ts?reload=fe${++reloadN}`);
    await R.policiesReady;
    return R;
}
/** The refusal's words for a delete that asks with no step to ask on, and the count when one is given. */
export const needsPerson = (id, name, count = 0) => `Deleting '/files/attached/${id}/${name}' needs the person's approval, and this code has no step to ask on.${count > 0 ? withCount(count) : ""}`;
/** The refusal's words for a delete a policy denies, naming the rule's label. */
export const deniedBy = (id, name, label, count = 0) => `Deleting '/files/attached/${id}/${name}' is refused by a policy (${label}).${count > 0 ? withCount(count) : ""}`;
/** Assert that `r` is a refusal (not `ok`), and return it. */
export function refusal(r, what = "") {
    assert.ok(r && typeof r === "object", `expected a refusal, got ${JSON.stringify(r)} ${what}`);
    assert.ok(!("ok" in r), `expected a refusal, got ${JSON.stringify(r)} ${what}`);
    assert.equal(typeof r.fail, "string", `refusal has a fail code: ${JSON.stringify(r)} ${what}`);
    assert.equal(typeof r.message, "string", `refusal has a message: ${JSON.stringify(r)} ${what}`);
    return r;
}
export const opRefusal = /^[a-z]+ is not available under attached\/; only deleting a file is\.$/;
export const withCount = (n) => ` This call had already deleted ${n} attached file${n === 1 ? "" : "s"}.`;
export const OK1 = { ok: { files: 1, folders: 0, hidden: 0 } };
export const MISSING = /no such file|No such file|not found/i;

/** A deferred and its resolver. */
export function deferred() { let resolve; const promise = new Promise((r) => { resolve = r; }); return { promise, resolve }; }
/** Wait until the next macrotask, letting a call reach its next await. */
export const tick = (ms = 15) => new Promise((r) => setTimeout(r, ms));

/**
 * A reader over one session's attached files, with a channel (or a fresh one per call).
 * @param o.hash the session
 * @param o.runDelete passed to the reader's deps (`(session, path, call) => Promise<...>`)
 * @param o.now the reader's clock
 * @param o.entries hide entries (`resolveHidden`)
 * @param o.agent a store to write `agent/` files (ml.fs writes on)
 * @param o.forms secret forms
 */
export function readerOver({ hash, runDelete, now = () => Date.now(), entries = [], agent = false, forms = [] } = {}) {
    const store = agent ? new AgentFiles({ idb: new IDBFactory(), dbName: "rtfe" }) : undefined;
    const source = {
        attached: async (s) => {
            if (s !== hash) return [];
            return (await savedOrHeldFiles(s)).map((f) => ({ handle: f.id, name: f.name, key: f.data, bytes: f.bytes, sha256: f.sha256, attachedMs: 1_700_000_000_000, turn: f.turn }));
        },
        blob: async (key) => (await values.get(key)).blob,
        secretForms: async () => forms,
        deleted: async (s) => (s === hash ? journal.openFileDeletes().filter((e) => e.session === s).map((e) => e.record) : []),
    };
    const hidden = (s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({
        source, now, hidden, hiddenAt: snapshotOf(hidden),
        ...(store ? { agent: store } : {}),
        ...(runDelete ? { runDelete } : {}),
    });
    const ch = reader.openChannel("files");
    ch.setSession(hash);
    const more = () => { const c = reader.openChannel("files"); c.setSession(hash); return c; };
    return { reader, ch, more, store };
}
/** `ch.unlink(path, txn)` then `commitTx`: the ok answer or the thrown FsError (with its code and message). */
export async function tryUnlink(ch, path) {
    const t = await ch.begin();
    try {
        await ch.unlink(path, t);
        await ch.commitTx(t);
        return { ok: true };
    } catch (e) {
        return { ok: false, code: e?.code, message: String(e?.message ?? e), err: e };
    }
}
/** One op of the same channel verb (rmdir, rename, mkdir), committed. */
export async function tryOp(ch, op, ...args) {
    const t = await ch.begin();
    try {
        await ch[op](...args, t);
        await ch.commitTx(t);
        return { ok: true };
    } catch (e) {
        return { ok: false, code: e?.code, message: String(e?.message ?? e), err: e };
    }
}

/**
 * `ml.fs` over the same stack: mlFs → isoServer → fsCallFor → fsServer → the reader's channel.
 * @param o.hash the session and run id
 * @param o.runDelete the reader's hook
 * @param o.writes allow write ops (default true, so `rm` reaches the reader)
 */
export function fsOver({ hash, runDelete, writes = true, forms = [] } = {}) {
    const { reader } = readerOver({ hash, runDelete, agent: writes, forms });
    const server = fsServer(() => reader.openChannel("files"));
    let last = undefined;
    const relay = fsCallFor(hash, {
        send: async (m) => {
            if (m.type === "FS_CALL") { last = await server.call(m.key, m.session, m.op, m.args); return last; }
            server.end(m.key);
            return undefined;
        },
    });
    const serve = isoServer(hash, [], { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }), fs: relay.fs, ...(writes ? { fsWrites: true } : {}) });
    const ask = async (req) => {
        const r = await serve(req);
        if (typeof r.error === "string") { const e = new Error(r.error); if (typeof r.code === "string") e.code = r.code; throw e; }
        return r.ok;
    };
    const fs = mlFs((op, args) => ask({ op: "fs", call: op, args }), { writes });
    return { fs, ask, serve, server, relay, get last() { return last; } };
}
/** Every key of the run log for a session, as JSON. */
export const logOf = async (hash) => JSON.stringify(await runLog.forRun(hash));

/** The proposal module and the facts a files-edit rule is judged on for an attached file. */
export const proposal = await import("../src/sw/policy-proposal.ts");
export function factsFor(hash, f, over = {}) {
    return {
        op: "delete", path: `attached/${f.id}/${f.name}`, exists: true, referenced: false,
        attachedAt: new Date(1_700_000_000_000).toISOString(), size: f.bytes, lastRead: new Date(1_700_000_100_000).toISOString(), ...over,
    };
}
/** A `DeletedFile` record for an attached file, as the journal holds it. */
export const recOf = (f, at = 1_700_000_000_000, by = "person") => ({ id: f.id, name: f.name, size: f.bytes, turn: f.turn ?? 1, at, by });
