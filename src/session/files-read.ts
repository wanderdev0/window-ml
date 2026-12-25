// files-read.ts — the fixed sentences and shapes of `files.read`, the range a Download of a session's file is made from (docs/spec/FILE_MANAGE.md).

/** Every refusal `files.read` may carry: fixed text, never a path, a name, a size or a byte of the file. */
export const READ_SENTENCE = {
    hub: "This runtime manages files only from this browser.",
    noRuntime: "this runtime reads no files out",
    path: "path is a file under /files/, written without a leading slash",
    range: "offset is a whole number of bytes from 0, and length one from 1 to 524288",
    missing: "no such file",
    notAFile: "not a file",
    shared: "this file cannot be read: its name is shared by two entries",
    hidden: "this file is hidden",
    /** the file was replaced between two ranges of one read */
    changed: "the file changed while it was read",
    unavailable: "The file could not be read.",
} as const;

/** The most bytes one `files.read` answers: the reader's own chunk. */
export const FILE_READ_MAX = 512 * 1024;

/** A failure kind `files.read` answers with. */
export type ReadFail = "invalid" | "not-found" | "conflict" | "forbidden" | "unsupported" | "unavailable";
/** One range of a file: its bytes, the whole file's size, and which stored version they are of (opaque; sent back with
 *  the next range, so a file replaced between two is refused and never read half old and half new). `masked` is present
 *  when a registered value in this range was replaced ({@link tellsMasked}); absent means nothing is said. */
export interface FileRange { size: number; version: string; base64: string; masked?: true }
/** An answer: the range, or the command's failure kind with its fixed sentence. */
export type FileReadAnswer = { ok: FileRange } | { fail: ReadFail; message: string };

/**
 * May an answer to this range say it was masked? Only a Download's own ranges, whole chunks from a chunk's edge: a free
 * offset or a shorter length would let a caller narrow down where a value is and how long.
 * @param offset the first byte asked for
 * @param length the length asked for
 */
export const tellsMasked = (offset: number, length: number): boolean => length === FILE_READ_MAX && offset % FILE_READ_MAX === 0;

const whole = (n: unknown): n is number => typeof n === "number" && Number.isSafeInteger(n);

/** Is this a range `files.read` answers: whole numbers, from 0, of 1 byte to {@link FILE_READ_MAX}, and a version that is text or absent. */
export function isReadRange(offset: unknown, length: unknown, version?: unknown): boolean {
    return whole(offset) && offset >= 0 && whole(length) && length >= 1 && length <= FILE_READ_MAX && (version === undefined || typeof version === "string");
}
