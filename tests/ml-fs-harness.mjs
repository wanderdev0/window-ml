// ml-fs-harness.mjs — `ml.fs` over every layer it crosses, in one process: the world's facade (ml-fs.ts), the call's
// server in the worker (iso-channel.ts), the worker's relay (sw-fs-call.ts), the offscreen document's server
// (fs-serve.ts) and the reader (ranged-reader.ts), with a fake shelf as the reader's source. Used by ml-fs.test.mjs and
// ml-fs-parity.test.mjs.
import { createRequire } from "node:module";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { fsServer } from "../src/session/fs-serve.ts";
import { notifyingCommits } from "../src/session/files-list-serve.ts";
import { fsCallFor } from "../src/sw/sw-fs-call.ts";
import { isoServer } from "../src/sw/iso-channel.ts";
import { mlFs } from "../src/ml/ml-fs.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const enc = new TextEncoder();
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");

/**
 * A session's files behind `ml.fs`.
 * @param o.sessions each session's attachments: `{ handle, name, bytes (string or Uint8Array), attachedMs? }`
 * @param o.deleted each session's records of deleted attachments (`DeletedFile`)
 * @param o.forms the secrets' forms the reader masks (secret-mask.ts `SecretForm`)
 * @param o.runId the run whose session the reads are of (default "s1")
 * @param o.agent give the reader a store of run-made files (agent-files.ts on fake-indexeddb), so `agent/` holds files
 * @param o.writes build the worker's server and the facade with writes on (iso-channel.ts `fsWrites`, `mlFs`'s
 *   `writes`); implies `agent`. Off, as production builds them until the red-team pass
 * @param o.workerWrites the worker's switch alone (`fsWrites`), default `writes`; implies `agent`
 * @param o.bindingWrites the binding's switch alone (`mlFs`'s `writes`), default `writes`; implies `agent`
 * @param o.quotaBytes the session's quota for run-made files (the `filesQuotaMB` setting, in bytes), or an async
 *   function giving it at each ask, for a row that changes the setting mid-write
 * @param o.storageFree the browser's estimate of its free storage, in bytes, or null for none (the reader's
 *   `storageFree`); absent, the reader has none
 * @param o.hidden the hide rule (`(session, path) => boolean`, the reader's `hidden`), read at each ask; absent, nothing is hidden
 * @param o.onLost the reader's `onLost`: each write a channel's end discarded unsaved (`LostWrite`)
 * @param o.storeHidden the store's own rule alone (`(session, path) => boolean`, the reader's `hiddenAt` snapshot), taking
 *   precedence over `hidden` there; with `hidden` absent too, the reader's own check is off and the store alone holds
 * @returns `fs` (ml.fs), `ask` (the world's raw channel, as a script that bypasses the facade would call it), `serve`
 *   (the iso server), `server` (the offscreen side), `sent` (every message the relay sent), `end` (the exec's end),
 *   `relay` (the worker's side, with `noSpace()`),
 *   `clock` (`{ t }`, the offscreen server's time, for the idle rows), `committed` (each session a commit through the
 *   server reported), and with `agent`, `put(session, path, bytes)`, which commits a file at a reader path
 *   (`agent/x.txt`) as an earlier run did, `get(session, path)`, its bytes or null, and `usage(session)`, its stored total
 */
export function fsOver({ sessions = {}, deleted, forms = [], runId = "s1", agent = false, writes = false, workerWrites = writes, bindingWrites = writes, quotaBytes, storageFree, hidden, storeHidden, onLost } = {}) {
    if (workerWrites || bindingWrites) agent = true;
    const data = {}, rows = {};
    for (const [s, files] of Object.entries(sessions)) {
        rows[s] = files.map((f, i) => {
            const bytes = typeof f.bytes === "string" ? enc.encode(f.bytes) : f.bytes;
            const key = `${s}:${f.handle}:${i}`;
            data[key] = bytes;
            return { handle: f.handle, name: f.name, key, bytes: bytes.length, sha256: `sha-${key}`, attachedMs: f.attachedMs ?? 5000 };
        });
    }
    const source = { attached: async (s) => rows[s] ?? [], blob: async (k) => new Blob([data[k]]), secretForms: async () => forms, ...(deleted ? { deleted: async (s) => deleted[s] ?? [] } : {}) };
    const store = agent ? new AgentFiles({ idb: new IDBFactory(), dbName: "mlfs" }) : undefined;
    const reader = new RangedReader({ source, now: () => 1000, ...(store ? { agent: store } : {}), ...(quotaBytes !== undefined ? { quotaBytes: typeof quotaBytes === "function" ? quotaBytes : async () => quotaBytes } : {}), ...(storageFree !== undefined ? { storageFree: async () => storageFree } : {}), ...(hidden ? { hidden: async (s, p) => hidden(s, p) } : {}), ...(store ? { hiddenAt: snapshotOf(storeHidden ?? hidden ?? (() => false)) } : {}), ...(onLost ? { onLost } : {}) });
    const put = async (session, path, bytes) => {
        const ch = reader.openChannel("files");
        ch.setSession(session);
        const t = await ch.begin();
        const { wfd } = await ch.openWrite(path, "w", t);
        await ch.write(wfd, 0, typeof bytes === "string" ? enc.encode(bytes) : bytes);
        await ch.closeWrite(wfd);
        await ch.commitTx(t);
        ch.dispose();
    };
    const get = async (session, path) => {
        const ch = reader.openChannel("files");
        ch.setSession(session);
        try {
            const { fd, size } = await ch.open(path);
            const out = new Uint8Array(size);
            for (let at = 0; at < size;) at += await ch.read(fd, at, Math.min(512 * 1024, size - at), out.subarray(at));
            return out;
        } catch (e) { if (e?.code === "ENOENT") return null; throw e; } finally { ch.dispose(); }
    };
    const usage = async (session) => store.usage(session);
    const clock = { t: 0 }, committed = [];
    const server = fsServer(() => notifyingCommits(reader.openChannel("files"), (s) => committed.push(s)), () => clock.t);
    const sent = [];
    const relay = fsCallFor(runId, {
        send: async (m) => {
            sent.push(m);
            if (m.type === "FS_CALL") return server.call(m.key, m.session, m.op, m.args);
            server.end(m.key);
            return undefined;
        },
    });
    const serve = isoServer(runId, [], { deref: () => undefined, holders: async () => null, columns: async () => ({ rowCount: 0, columns: {} }), fs: relay.fs, ...(workerWrites ? { fsWrites: true } : {}) });
    // As the wrapper's `__chanAsk` does (sw-isolated-exec.ts): an error answer throws, carrying its code.
    const ask = async (req) => {
        const r = await serve(req);
        if (typeof r.error === "string") { const e = new Error(r.error); if (typeof r.code === "string") e.code = r.code; throw e; }
        return r.ok;
    };
    const fs = mlFs((op, args) => ask({ op: "fs", call: op, args }), { writes: bindingWrites });
    return { fs, ask, serve, server, sent, end: relay.end, relay, put, get, usage, clock, committed, reader, store };
}
