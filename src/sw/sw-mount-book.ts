// sw-mount-book.ts — the worker's side of a workbook in a folder on disk: the one-use tickets by which the offscreen document pulls a judged file's bytes, and the sheet it answers, rebuilt (XLSX_PREVIEW.md, "A file in a folder on disk").

import { bytesToB64 } from "../contract/bytes-b64";
import { READ_CHUNK } from "../shell/host-protocol";
import type { BookRead, BookRequest } from "../session/files-mounts";
import type { MountBookAsk } from "../session/mount-book-serve";
import { ensureOffscreen, isOffscreenSender } from "./sw-offscreen";
import { sheetOf } from "./sw-files-preview";

/** The live tickets: the file's size, the next offset it may give, and the read bound to the file as it was judged. */
const tickets = new Map<string, { size: number; next: number; read: BookRequest["read"] }>();   // state: plumbing — a ticket dies with its request, and with the worker

/**
 * Have one judged workbook read by the offscreen document. The message names a ticket and holds no byte of the file; the
 * ticket is dead once this settles, and once `signal` aborts.
 * @param req the judged file: how to read it, and how long is left
 * @returns the sheet, the reader's refusal, or null when it could not be read
 */
export async function mountBook(req: BookRequest): Promise<BookRead> {
    await ensureOffscreen();
    if (req.signal.aborted) return null;
    const ticket = crypto.randomUUID();
    const end = (): void => { tickets.delete(ticket); };
    tickets.set(ticket, { size: req.size, next: 0, read: req.read });
    req.signal.addEventListener("abort", end, { once: true });
    try {
        const ask: MountBookAsk = { ticket, session: req.session, size: req.size, ms: req.deadline - Date.now(), ...(req.sheet === undefined ? {} : { sheet: req.sheet }) };
        const r = await chrome.runtime.sendMessage({ type: "FILES_BOOK", ...ask }) as { table?: unknown; none?: unknown } | null | undefined;
        if (!r || typeof r !== "object") return null;
        if (r.none === "refused" || r.none === "no-sheet" || r.none === "unread") return { none: r.none };
        const table = sheetOf(r.table);
        return table && { table };
    } finally {
        end();
        req.signal.removeEventListener("abort", end);
    }
}

/**
 * FILES_BOOK_CHUNK: the next chunk of a ticket's file, to the offscreen document only. A ticket gives each chunk once and
 * in order. An offset that is not the next one, a read that fails and the last chunk each end it.
 * @param message `{ ticket, offset }`
 * @param sender who sent it
 * @returns the chunk as base64, or null with nothing read
 */
export async function bookChunk(message: { ticket?: unknown; offset?: unknown }, sender: chrome.runtime.MessageSender): Promise<string | null> {
    if (!isOffscreenSender(sender) || typeof message?.ticket !== "string") return null;
    const ticket = message.ticket, t = tickets.get(ticket);
    if (!t) return null;
    if (message.offset !== t.next) { tickets.delete(ticket); return null; }
    const at = t.next, length = Math.min(READ_CHUNK, t.size - at);
    t.next = at + length;
    if (t.next >= t.size) tickets.delete(ticket);
    try { return bytesToB64(await t.read(at, length)); } catch { tickets.delete(ticket); return null; }
}
