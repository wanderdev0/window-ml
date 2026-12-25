// file-download.ts — a session's file read whole, range by range, for the person's Download from the files panel (docs/spec/FILE_MANAGE.md).

import type { CommandResult } from "../session/session-host";
import { b64ToBytes } from "../contract/bytes-b64";
import { FILE_READ_MAX, READ_SENTENCE } from "../session/files-read";
import { holdsRefusedChar } from "../session/new-name";

/** How one range is asked for: `files.read` of one file, from `offset`, of the version an earlier range answered. */
export type AskRange = (offset: number, length: number, version?: string) => Promise<CommandResult<"files.read">>;

/** The file's bytes, `masked` when a registered value in them was replaced; or the sentence to show the person. */
export type Downloaded = { ok: Blob; masked: boolean } | { error: string };

/**
 * A whole file, each range asked for once and in order. Each range becomes a Blob as it arrives, which the browser keeps
 * outside the page's memory. The type is plain bytes whatever the file is, so nothing opens it instead of saving it.
 * @param ask sends one range's command
 */
export async function readWholeFile(ask: AskRange): Promise<Downloaded> {
    const parts: Blob[] = [];
    let at = 0, size = 0, version: string | undefined, masked = false;
    do {
        const r = await ask(at, FILE_READ_MAX, version);
        if (!r.ok) return { error: r.error.message };
        const bytes = b64ToBytes(r.data.base64);
        ({ size, version } = r.data);
        // A range that is not the one asked for would leave a hole or never end.
        if (!bytes || bytes.length !== Math.min(FILE_READ_MAX, size - at)) return { error: READ_SENTENCE.unavailable };
        masked ||= r.data.masked === true;
        parts.push(new Blob([bytes as Uint8Array<ArrayBuffer>]));
        at += bytes.length;
    } while (at < size);
    return { ok: new Blob(parts, { type: "application/octet-stream" }), masked };
}

/**
 * The name a download is saved under: the shown file name, each control or direction character as `_`, so the name on
 * the person's disk reads as what it is.
 * @param path the file's shown path
 */
export function downloadName(path: string): string {
    return [...path.slice(path.lastIndexOf("/") + 1)].map((c) => holdsRefusedChar(c) ? "_" : c).join("") || "file";
}
