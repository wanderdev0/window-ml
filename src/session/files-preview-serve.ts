// files-preview-serve.ts — the offscreen document's side of `files.preview` for the shelf: the start of one file of a session's `/files/`, read through the model's own ranged reader (so the hide rule and the secret mask apply), cut at the bound, and classified as text or binary (FILE_ATTACHMENTS.md, "The preview").

// The worker names the session from its own record (session-commands.ts checks the command's sender and session first);
// this side opens a channel, sets that session, reads one prefix and disposes of the channel, so nothing is held between
// requests and nothing is cached: a changed file is read fresh. Every refusal is one of PREVIEW_SENTENCE's fixed
// sentences: a reader's own message carries the path, so none is passed on. Nothing here writes a log, a console line or
// a store: the bytes are drawn and dropped by the client.
// The shelf has no host: without `mount` every path is a store path, so a root-like path is simply not found.

import { FILES_CHUNK, type FilesChannel, type FileStat } from "../python/files-reader";
import { FILE_PREVIEW_MAX, type FilePreview } from "./session-host";
import { PREVIEW_SENTENCE } from "./files-preview";
import { isBinary } from "./cell-edits";
import { isFilePath } from "./mount-path";
import { fakeOverlap, type FakedForm } from "../secret-fake";
import { maskOverlap } from "../secret-mask";
import { XLSX_BOUNDS } from "./xlsx-wire";
import type { XlsxParse } from "./xlsx-host";
import { maskedSheet } from "./xlsx-mask";

/** The most previews waiting behind the ones being read; past it a request is answered busy before a channel opens. */
export const PREVIEW_QUEUE_MAX = 8;
/** The wall-clock cap on one preview's channel waits (stat, open, reads, close, together); past it the request is
 *  answered unavailable, its admission freed and its channel disposed. */
export const PREVIEW_READ_TIMEOUT_MS = 10_000;

/** A failure kind the command answers with. */
export type PreviewFail = "invalid" | "not-found" | "forbidden" | "unsupported" | "failed" | "unavailable";
/** An answer: the preview, or the command's own failure kind with its fixed sentence. */
export type FilesPreviewAnswer = { ok: FilePreview } | { fail: PreviewFail; message: string };

/** Which sentences each failure kind may carry; the first is the kind's default. No text a server or a reader made up
 *  reaches a client. */
const ALLOWED: Record<PreviewFail, readonly string[]> = {
    invalid: [PREVIEW_SENTENCE.path, PREVIEW_SENTENCE.notAFile, PREVIEW_SENTENCE.shared, PREVIEW_SENTENCE.max, PREVIEW_SENTENCE.tooLarge, PREVIEW_SENTENCE.sheet],
    "not-found": [PREVIEW_SENTENCE.noSuchFile],
    forbidden: [PREVIEW_SENTENCE.hidden],
    unsupported: [PREVIEW_SENTENCE.noRuntime, PREVIEW_SENTENCE.hub, PREVIEW_SENTENCE.sheetUnread],
    failed: [PREVIEW_SENTENCE.unavailable],
    unavailable: [PREVIEW_SENTENCE.unavailable, PREVIEW_SENTENCE.busy],
};

/**
 * A refusal as a client may read it: the kind, and the sentence when it is one this kind may carry, else the kind's
 * default. A kind that is not one of the command's is `unavailable`.
 * @param fail the kind a server answered
 * @param message the sentence it gave
 */
export function previewRefusal(fail: unknown, message: unknown): { fail: PreviewFail; message: string } {
    const kind: PreviewFail = typeof fail === "string" && Object.hasOwn(ALLOWED, fail) ? fail as PreviewFail : "unavailable";
    // The sentence itself, or one of this kind's sentences that a reader followed with its own words (a path, a name):
    // only the fixed sentence is kept, so the answer is always one of ALLOWED's strings and never the rest.
    const named = typeof message !== "string" ? undefined
        : ALLOWED[kind].find((a) => message === a) ?? ALLOWED[kind].find((a) => message.startsWith(`${a} `));
    return { fail: kind, message: named ?? ALLOWED[kind][0] };
}

/** Is `max` a byte count a caller may ask for: a whole number, at least 1 (absent means the bound). */
export function isPreviewMax(max: unknown): max is number | undefined {
    return max === undefined || (typeof max === "number" && Number.isSafeInteger(max) && max >= 1);
}

/** Is `sheet` a place in a workbook's list: a whole number, at least 0 (absent means the first sheet not hidden). */
export function isPreviewSheet(sheet: unknown): sheet is number | undefined {
    return sheet === undefined || (typeof sheet === "number" && Number.isSafeInteger(sheet) && sheet >= 0);
}

/**
 * How many leading bytes of `b` are whole UTF-8: `b.length`, less an incomplete multi-byte sequence at its end. Only a
 * read that STOPPED is cut this way; a lone continuation byte or a bad lead is left for `isBinary` to judge.
 * @param b the bytes read
 */
export function wholeUtf8Length(b: Uint8Array): number {
    // A sequence is at most four bytes, so its lead is among the last four.
    for (let back = 1; back <= Math.min(4, b.length); back++) {
        const c = b[b.length - back];
        if ((c & 0xc0) === 0x80) continue;                  // a continuation byte: keep looking for the lead
        const need = c >= 0xf0 ? 4 : c >= 0xe0 ? 3 : c >= 0xc0 ? 2 : 1;
        return need > back ? b.length - back : b.length;
    }
    return b.length;
}

/** What the server needs: a fresh channel on the `files` volume, and for a workbook its reader and the session's forms. The
 *  shelf has no host to ask. */
export interface FilesPreviewDeps {
    open: () => FilesChannel;
    /** the workbook reader (xlsx-host.ts); absent, a workbook is a binary file */
    parse?: XlsxParse;
    /** the session's registered values with their fakes, for the text a workbook unpacks to; a throw answers unavailable */
    forms?: (session: string) => Promise<readonly FakedForm[]>;
    /** The read cap, in ms; `PREVIEW_READ_TIMEOUT_MS` when absent (a test shortens it). */
    readTimeoutMs?: number;
}

/** Do these bytes start as a zip's first entry does: what a file named `.xlsx` must, to be read as a workbook. */
export const isZip = (b: Uint8Array): boolean => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 3 && b[3] === 4;

/** Thrown by a channel wait that ran past the read cap. */
class ReadTimeout extends Error {}

/** The reader's refusal of a stat or an open as the command's: never its message, which carries the path. */
function readerRefusal(code: unknown, at: "stat" | "open"): FilesPreviewAnswer {
    switch (code) {
        case "ENOENT": case "ENOTDIR": return { fail: "not-found", message: PREVIEW_SENTENCE.noSuchFile };
        case "EISDIR": return { fail: "invalid", message: PREVIEW_SENTENCE.notAFile };
        // At stat, EACCES is only a shown name two stored entries share (a hidden entry is stat'ed and marked); at open,
        // after a stat that found one entry, it is the hidden rule.
        case "EACCES": return at === "stat" ? { fail: "invalid", message: PREVIEW_SENTENCE.shared } : { fail: "forbidden", message: PREVIEW_SENTENCE.hidden };
        default: return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
    }
}

/**
 * The server for the shelf's `files.preview`.
 * @param deps the channel opener
 * @returns `preview`, which answers one request
 */
export function filesPreviewServer(deps: FilesPreviewDeps) {
    let admitted = 0;   // state: plumbing, requests between admission and answer
    return {
        /**
         * The start of one file, masked as the model reads it.
         * @param session the session's hash, as the worker resolved it
         * @param path the file, session-relative (`agent/notes.md`, `attached/<handle>/data.csv`)
         * @param max the most bytes of text asked for; clamped to `FILE_PREVIEW_MAX`, the bound when absent
         * @param sheet which sheet of a workbook, from 0; for any other file it is refused
         */
        async preview(session: unknown, path: unknown, max?: unknown, sheet?: unknown): Promise<FilesPreviewAnswer> {
            if (!isFilePath(path)) return { fail: "invalid", message: PREVIEW_SENTENCE.path };
            if (!isPreviewMax(max)) return { fail: "invalid", message: PREVIEW_SENTENCE.max };
            if (!isPreviewSheet(sheet)) return { fail: "invalid", message: PREVIEW_SENTENCE.sheet };
            if (typeof session !== "string" || !session) return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
            if (admitted > PREVIEW_QUEUE_MAX) return { fail: "unavailable", message: PREVIEW_SENTENCE.busy };
            admitted++;
            try { return await one(session, path, Math.min(max ?? FILE_PREVIEW_MAX, FILE_PREVIEW_MAX), sheet); } finally { admitted--; }
        },
    };

    /** One admitted request: stat, open, one bounded read, with the channel closed on every path. */
    async function one(session: string, path: string, bound: number, sheet: number | undefined): Promise<FilesPreviewAnswer> {
        const ch = deps.open();
        let fd: number | null = null;
        const deadline = Date.now() + (deps.readTimeoutMs ?? PREVIEW_READ_TIMEOUT_MS);
        let timedOut = false;
        const within = <T>(p: Promise<T>): Promise<T> => new Promise<T>((resolve, reject) => {
            const t = setTimeout(() => { timedOut = true; reject(new ReadTimeout()); }, Math.max(0, deadline - Date.now()));
            p.then((v) => { clearTimeout(t); resolve(v); }, (e) => { clearTimeout(t); reject(e); });
        });
        try {
            ch.setSession(session);
            // The stat decides before a byte is read: a directory, a hidden entry, a missing one.
            let st: FileStat;
            try { st = await within(ch.stat(path)); } catch (e) { if (e instanceof ReadTimeout) throw e; return readerRefusal((e as { code?: unknown })?.code, "stat"); }
            if (st.kind !== "file") return { fail: "invalid", message: PREVIEW_SENTENCE.notAFile };
            if (st.hidden) return { fail: "forbidden", message: PREVIEW_SENTENCE.hidden };
            let size: number;
            try { ({ fd, size } = await within(ch.open(path))); } catch (e) { if (e instanceof ReadTimeout) throw e; return readerRefusal((e as { code?: unknown })?.code, "open"); }
            const at = fd;
            /** The file's first `want` bytes, never one past them: each piece asked is clipped to what is left. */
            const start = async (want: number): Promise<Uint8Array<ArrayBuffer>> => {
                const buf = new Uint8Array(want);
                let got = 0;
                while (got < want) {
                    const len = Math.min(FILES_CHUNK, want - got);
                    const n = await within(ch.read(at, got, len, buf.subarray(got, got + len)));
                    if (n <= 0) break;
                    got += n;
                }
                return buf.subarray(0, got);
            };
            const zip = /\.xlsx$/i.test(path) && !!deps.parse && !!deps.forms && isZip(await start(Math.min(size, 4)));
            if (zip && size <= XLSX_BOUNDS.file) {
                const forms = await within(deps.forms!(session));
                const file = await start(size);
                if (file.length === size) {
                    // Its own deadline is what is left of the request's, and it kills the worker: nothing here waits longer.
                    const r = await deps.parse!({ bytes: file.buffer, sheet, over: Math.max(fakeOverlap(forms), maskOverlap(forms)) }, deadline - Date.now());
                    if (!r) return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
                    if ("table" in r) return { ok: { size, read: size, stopped: false, table: maskedSheet(r.table, forms) } };
                    if (r.none === "unread") return { fail: "unsupported", message: PREVIEW_SENTENCE.sheetUnread };
                }
            }
            if (sheet !== undefined) return { fail: "invalid", message: PREVIEW_SENTENCE.sheet };
            const buf = await start(Math.min(size, bound)), read = buf.length;
            const stopped = read < size;
            // A read that stopped inside a character drops that character's incomplete bytes; `read` still counts them.
            const body = buf.subarray(0, stopped ? wholeUtf8Length(buf.subarray(0, read)) : read);
            if (zip || isBinary(body)) return { ok: { size, read, stopped } };
            return { ok: { size, text: new TextDecoder().decode(body), read, stopped } };
        } catch {
            return { fail: "unavailable", message: PREVIEW_SENTENCE.unavailable };
        } finally {
            // After a timeout the channel is not waited on again: disposing of it is the only clean-up.
            if (fd !== null && !timedOut) { try { await within(ch.close(fd)); } catch { /* the channel is going anyway */ } }
            ch.dispose();
        }
    }
}
