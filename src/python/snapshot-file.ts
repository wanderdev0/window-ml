// snapshot-file.ts — the form of a saved Python state on disk: the record, its tag and the compressed memory in one file.

// docs/spec/PYTHON_SNAPSHOT.md, "Integrity". The layout is fixed, so that one file has one reading:
//   magic (8 bytes) | record length (u32, little-endian) | record (UTF-8 JSON) | tag (32 bytes) | image (the rest)
// The tag covers the head, the record and the image's length and SHA-256 (`signedBytes`). It is checked before the record
// is parsed and before a byte of the image is decompressed. Nothing here holds the key (snapshot-key.ts does).

/** The first bytes of the file: what it is, and the version of this layout. */
const MAGIC = new TextEncoder().encode("wmlpys\x00\x01");
/** The tag's length: HMAC-SHA-256. */
export const TAG_BYTES = 32;
const HEAD = MAGIC.length + 4;
/** The longest record read. One of the whole start-up set is far below it. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;

/** A file taken apart, with nothing in it believed yet. */
export interface SnapshotParts { record: Uint8Array<ArrayBuffer>; tag: Uint8Array<ArrayBuffer>; image: Blob }

/** The magic and the record's length, as they stand at the front of the file. */
function head(recordBytes: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(HEAD);
    out.set(MAGIC);
    new DataView(out.buffer).setUint32(MAGIC.length, recordBytes, true);
    return out;
}

/**
 * The bytes the tag is made over. The record's length stands before it and the image goes in by its length and hash, so
 * no byte can move between the two and keep the tag.
 * @param record the record's bytes
 * @param image the compressed memory
 */
export async function signedBytes(record: Uint8Array<ArrayBuffer>, image: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", image));
    const out = new Uint8Array(HEAD + record.length + 8 + hash.length);
    out.set(head(record.length));
    out.set(record, HEAD);
    new DataView(out.buffer).setBigUint64(HEAD + record.length, BigInt(image.length), true);
    out.set(hash, HEAD + record.length + 8);
    return out;
}

/**
 * One file from its parts.
 * @param record the record's bytes
 * @param tag the tag over {@link signedBytes}
 * @param image the compressed memory
 */
export function joinSnapshot(record: Uint8Array<ArrayBuffer>, tag: Uint8Array<ArrayBuffer>, image: Uint8Array<ArrayBuffer>): Blob {
    if (tag.length !== TAG_BYTES) throw new Error(`a tag is ${TAG_BYTES} bytes, not ${tag.length}`);
    if (record.length > MAX_RECORD_BYTES) throw new Error("the record is too large");
    return new Blob([head(record.length), record, tag, image]);
}

/**
 * Take a file apart by its layout alone. Only the head, the record and the tag are read into memory.
 * @param file the stored file
 * @returns its parts, or null when it is too short, is of another layout or states a record it does not hold
 */
export async function splitSnapshot(file: Blob): Promise<SnapshotParts | null> {
    const front = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
    if (front.length < HEAD || MAGIC.some((b, i) => front[i] !== b)) return null;
    const length = new DataView(front.buffer).getUint32(MAGIC.length, true), body = HEAD + length + TAG_BYTES;
    if (length > MAX_RECORD_BYTES || file.size < body) return null;
    const rest = new Uint8Array(await file.slice(HEAD, body).arrayBuffer());
    return { record: rest.slice(0, length), tag: rest.slice(length), image: file.slice(body) };
}

/** A tag in hex, the name an age mark knows its image by. */
export const tagName = (tag: Uint8Array): string => [...tag].map((b) => b.toString(16).padStart(2, "0")).join("");
