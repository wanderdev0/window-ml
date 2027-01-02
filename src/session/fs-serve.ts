// fs-serve.ts — the offscreen document's side of `ml.fs`: a reader channel per isolated exec, its session set from the worker's message, serving the read ops and, through the same channel verbs as Python's mount, the write ops (FILE_ATTACHMENTS.md, "`ml.fs`", "Writes").

// The worker names the exec by a key it minted (sw-fs-call.ts) and the session from its own run record; this side holds
// one channel per key, so a descriptor an exec opened is that exec's, and closes with it (`end`), when it has sat idle
// past `FS_IDLE_MS`, or when more than `FS_CHANNELS_MAX` are open (the oldest first). A key keeps the session it was
// opened with. Every read passes through the reader's own read, which masks every secret form (secret-mask.ts). A write
// goes through the reader's write verbs, so its commit meets what a Python close meets: the layout's EROFS, the quota,
// the reserved names and the splice. A channel's end aborts every transaction it holds: an uncommitted file is
// discarded, the previous version stands. Which ops reach here is the worker's decision (iso-channel.ts `fsWrites`).

import { FILES_CHUNK, type FilesChannel } from "../python/files-reader";
import { FS_READ_OPS, FS_WRITE_OPS, type FsOp } from "../ml/ml-fs";
import { b64ToBytes, bytesToB64 } from "../contract/bytes-b64";

/** How long an exec's channel may sit unused before it is closed: an exec whose `FS_END` never came (a worker evicted). */
export const FS_IDLE_MS = 10 * 60 * 1000;

/** The most exec channels open at once; past it the least recently used closes. */
export const FS_CHANNELS_MAX = 32;

/** An answer: the reader's data, or its errno code, with ENOSPC's line, a deleted file's sentence or that of a change not made beside it. */
export type FsServeAnswer = { ok: unknown } | { code: string; hint?: string };

/** The longest line passed to the worker: the reader's, with a path in it, is far shorter. */
export const FS_HINT_MAX = 2000;

/** Every op this server answers. */
const OPS: readonly unknown[] = [...FS_READ_OPS, ...FS_WRITE_OPS];

/**
 * The server for `ml.fs`'s channels.
 * @param open opens a channel on the reader's "files" volume
 * @param now the clock
 * @returns `call` for an `FS_CALL`, `end` for an `FS_END`, and `size` (open channels, for tests)
 */
export function fsServer(open: () => FilesChannel, now: () => number = Date.now) {
    const chans = new Map<string, { channel: FilesChannel; session: string; last: number; busy: number }>();   // state: plumbing — an exec's channel, closed with it
    const drop = (key: string) => {
        const c = chans.get(key);
        if (!c) return;
        chans.delete(key);
        try { c.channel.dispose(); } catch { /* the reader is gone too */ }
    };
    const sweep = () => {
        const t = now();
        for (const [k, c] of chans) if (!c.busy && t - c.last > FS_IDLE_MS) drop(k);
        // Never one that is serving a call: a delete may be waiting for the person.
        for (const [k, c] of chans) { if (chans.size <= FS_CHANNELS_MAX) break; if (!c.busy) drop(k); }
    };
    return {
        /**
         * One read op for one exec.
         * @param key the exec's key
         * @param session the run's session, as the worker read it
         * @param op the op
         * @param args its arguments, checked by the worker (iso-channel.ts `fsArgsOk`)
         */
        async call(key: unknown, session: unknown, op: unknown, args: unknown): Promise<FsServeAnswer> {
            if (typeof key !== "string" || !key || typeof session !== "string" || !session || !OPS.includes(op) || !Array.isArray(args)) return { code: "EINVAL" };
            sweep();
            let c = chans.get(key);
            // A key keeps its session: one that names another is not this exec's.
            if (c && c.session !== session) return { code: "EBADF" };
            if (!c) {
                const channel = open();
                channel.setSession(session);
                channel.callStart?.(key);
                c = { channel, session, last: now(), busy: 0 };
            }
            // Most recently used last, so the oldest is first to go.
            chans.delete(key);
            c.last = now();
            chans.set(key, c);
            c.busy++;
            sweep();
            const ch = c.channel, a = args as any[];
            try {
                switch (op as FsOp) {
                    case "stat": return { ok: await ch.stat(a[0]) };
                    case "opendir": return { ok: await ch.opendir(a[0], { limit: a[1]?.limit, ...(typeof a[1]?.cursor === "string" ? { cursor: a[1].cursor } : {}) }) };
                    case "open": return { ok: await ch.open(a[0]) };
                    case "fstat": return { ok: await ch.fstat(a[0]) };
                    case "close": return { ok: await ch.close(a[0]) ?? null };
                    case "statfs": return { ok: await ch.statfs(a[0]) };
                    case "read": {
                        const dest = new Uint8Array(Math.min(Math.max(0, Number(a[2]) || 0), FILES_CHUNK));
                        const n = await ch.read(a[0], a[1], dest.length, dest);
                        return { ok: { n, b64: bytesToB64(dest.subarray(0, n)) } };
                    }
                    case "begin": return { ok: await ch.begin() };
                    case "openWrite": return { ok: await ch.openWrite(a[0], a[1], a[2]) };
                    case "write": {
                        const bytes = b64ToBytes(String(a[2]));
                        if (!bytes || bytes.length > FILES_CHUNK) return { code: "EINVAL" };
                        await ch.write(a[0], a[1], bytes);
                        return { ok: null };
                    }
                    case "truncate": await ch.truncate(a[0], a[1]); return { ok: null };
                    case "closeWrite": await ch.closeWrite(a[0]); return { ok: null };
                    case "commitTx": await ch.commitTx(a[0]); return { ok: null };
                    case "abortTx": await ch.abortTx(a[0]); return { ok: null };
                    case "rename": await ch.rename(a[0], a[1], a[2]); return { ok: null };
                    case "copyFile": if (!ch.copyFile) throw { code: "EROFS", syscall: "copyfile", message: "read-only file system" }; await ch.copyFile(a[0], a[1], a[2], a[3]); return { ok: null };
                    case "unlink": await ch.unlink(a[0], a[1]); return { ok: null };
                    case "mkdir": await ch.mkdir(a[0], a[1]); return { ok: null };
                    case "rmdir": await ch.rmdir(a[0], a[1]); return { ok: null };
                }
            } catch (e) {
                const code = (e as { code?: unknown })?.code;
                // ENOSPC's own line (files-txn.ts `noSpace`, `browserFull`), for the worker to append once to the
                // exec's result: text that leaves here never sent on into the world (sw-fs-call.ts).
                const msg = (e as { message?: unknown })?.message;
                if (code === "ENOSPC" && typeof msg === "string" && msg.startsWith("ENOSPC: ") && msg.length <= FS_HINT_MAX) return { code, hint: msg };
                // The sentence for a file the person deleted, by the same way.
                if (code === "ENOENT" && (e as { why?: unknown }).why === "deleted" && typeof msg === "string" && msg.length <= FS_HINT_MAX) return { code, hint: msg };
                // The sentence for a change under attached/ that was not made, by the same way.
                if (code === "EROFS" && (e as { why?: unknown }).why === "files-edit" && typeof msg === "string" && msg.length <= FS_HINT_MAX) return { code, hint: msg };
                return { code: typeof code === "string" && /^E[A-Z]+$/.test(code) ? code : "EIO" };
            } finally { c.busy--; c.last = now(); }
        },
        /** An exec's end: its channel closes every descriptor it opened. */
        end(key: unknown): void { if (typeof key === "string") drop(key); },
        /** How many exec channels are open. */
        size: () => chans.size,
    };
}
