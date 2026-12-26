// sw-files-read.ts — the worker's side of `files.read`: one range of a session's file for the person's Download, read by the offscreen document (files-read-serve.ts) under the session the command handler resolved.

// The answer is rebuilt field by field, and a refusal keeps only one of the command's fixed sentences, so nothing else the
// offscreen document could say reaches a client.

import { ensureOffscreen } from "./sw-offscreen";
import { READ_SENTENCE, type FileRange, type FileReadAnswer, type ReadFail } from "../session/files-read";

/** How the worker reaches the offscreen document; replaced in tests. */
export interface ReadRelayDeps { send: (msg: unknown) => Promise<unknown> }
const defaultDeps: ReadRelayDeps = { send: async (msg) => { await ensureOffscreen(); return chrome.runtime.sendMessage(msg); } };

const FAILS: ReadonlySet<unknown> = new Set<ReadFail>(["invalid", "not-found", "conflict", "forbidden", "unsupported", "unavailable"]);
const SENTENCES: ReadonlySet<unknown> = new Set(Object.values(READ_SENTENCE));

/**
 * One range of one file of a session.
 * @param hash the session, as the command handler resolved it
 * @param path a shown path under `/files/`, its shape checked by the handler
 * @param offset the first byte
 * @param length the most bytes
 * @param version the version an earlier range answered, or undefined for the first
 * @param deps how to reach the offscreen document
 */
export async function readSessionFile(hash: string, path: string, offset: number, length: number, version: string | undefined, deps: ReadRelayDeps = defaultDeps): Promise<FileReadAnswer> {
    const r = await deps.send({ type: "FILES_READ", session: hash, path, offset, length, ...(version === undefined ? {} : { version }) }) as { ok?: Partial<FileRange>; fail?: unknown; message?: unknown } | null | undefined;
    const o = r?.ok;
    if (o && Number.isSafeInteger(o.size) && o.size! >= 0 && typeof o.version === "string" && typeof o.base64 === "string") return { ok: { size: o.size!, version: o.version, base64: o.base64, ...(o.masked === true ? { masked: true } : {}) } };
    if (!r || r.ok || !FAILS.has(r.fail) || !SENTENCES.has(r.message)) return { fail: "unavailable", message: READ_SENTENCE.unavailable };
    return { fail: r.fail as ReadFail, message: r.message as string };
}
