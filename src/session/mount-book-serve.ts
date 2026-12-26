// mount-book-serve.ts — the offscreen document's side of a workbook in a folder on disk: it pulls the file's bytes from the worker by a one-use ticket, has them parsed, and answers the masked sheet (XLSX_PREVIEW.md, "A file in a folder on disk").

// The bytes are asked for and never sent: a reply reaches only the document that asked, while a message from the worker
// is delivered to every extension page that listens. Any failure answers null, and no part of it says why.

import { b64ToBytes } from "../contract/bytes-b64";
import { READ_CHUNK } from "../shell/host-protocol";
import { fakeOverlap, type FakedForm } from "../secret-fake";
import { maskOverlap } from "../secret-mask";
import { isPreviewSheet, PREVIEW_READ_TIMEOUT_MS } from "./files-preview-serve";
import type { SheetPreview } from "./session-host";
import type { XlsxParse } from "./xlsx-host";
import { maskedSheet } from "./xlsx-mask";
import { XLSX_BOUNDS, type XlsxReply } from "./xlsx-wire";

/** What the document answers for one workbook: the masked sheet, the reader's refusal, or null when it could not be done. */
export type MountBookReply = { table: SheetPreview } | Extract<XlsxReply, { none: unknown }> | null;

/** What the worker asks the document for: never a byte of the file, a path or a mount. */
export interface MountBookAsk { ticket: string; session: string; size: number; sheet?: number; ms: number }

/** What the server needs: the workbook reader, the session's forms (a throw refuses), and the ask for one chunk. */
export interface MountBookDeps {
    parse: XlsxParse;
    forms: (session: string) => Promise<readonly FakedForm[]>;
    /** One chunk from `offset`, as base64; anything else ends the read. */
    pull: (ticket: string, offset: number) => Promise<unknown>;
}

/**
 * The server for a workbook the worker judged in a folder on disk.
 * @param deps the reader, the forms and the pull
 * @returns `book`, which answers one ask and never rejects
 */
export function mountBookServer(deps: MountBookDeps): { book: (ask: Partial<Record<keyof MountBookAsk, unknown>>) => Promise<MountBookReply> } {
    return {
        async book({ ticket, session, size, sheet, ms }) {
            if (typeof ticket !== "string" || typeof session !== "string" || !session || !isPreviewSheet(sheet)) return null;
            if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 1 || size > XLSX_BOUNDS.file || typeof ms !== "number" || !(ms > 0)) return null;
            const deadline = Date.now() + Math.min(ms, PREVIEW_READ_TIMEOUT_MS);
            try {
                // The forms first: with none to mask by, no byte is asked for.
                const forms = await deps.forms(session);
                const file = new Uint8Array(size);
                for (let at = 0; at < size;) {
                    if (Date.now() >= deadline) return null;
                    const sent = await deps.pull(ticket, at);
                    const chunk = typeof sent === "string" ? b64ToBytes(sent) : null;
                    if (!chunk || chunk.length !== Math.min(READ_CHUNK, size - at)) return null;
                    file.set(chunk, at);
                    at += chunk.length;
                }
                const r = await deps.parse({ bytes: file.buffer, sheet, over: Math.max(fakeOverlap(forms), maskOverlap(forms)) }, deadline - Date.now());
                return r && "table" in r ? { table: maskedSheet(r.table, forms) } : r;
            } catch { return null; }
        },
    };
}
