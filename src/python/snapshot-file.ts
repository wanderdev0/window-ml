// snapshot-file.ts — the form of a saved Python state on disk: the record, its tag and the compressed memory in one file.

// docs/spec/PYTHON_SNAPSHOT.md, "Integrity". The layout is fixed, so that one file has one reading:
//   magic (8 bytes) | record length (u32) | image length (u64) | record (UTF-8 JSON) | tag (32 bytes) | image
// Numbers are little-endian. The tag covers the first three, the record and the image's SHA-256 (`signedBytes`). It is
// checked before the record is parsed and before a byte of the image is decompressed, over the buffer the caller then
// uses (`openSnapshot`). Nothing here holds the key (snapshot-key.ts does).

/** The first bytes of the file: what it is, and the version of this layout. */
const MAGIC = new TextEncoder().encode("wmlpys\x00\x01");
/** The tag's length: HMAC-SHA-256. */
export const TAG_BYTES = 32;
const HEAD = MAGIC.length + 4 + 8;
/** The longest record read. One of the whole start-up set is far below it. */
export const MAX_RECORD_BYTES = 8 * 1024 * 1024;

/** A file taken apart, with nothing in it believed yet. */
export interface SnapshotParts { record: Uint8Array<ArrayBuffer>; tag: Uint8Array<ArrayBuffer>; image: Blob }

/** The magic and the two lengths, as they stand at the front of the file. */
function head(recordBytes: number, imageBytes: number): Uint8Array<ArrayBuffer> {
    const out = new Uint8Array(HEAD);
    out.set(MAGIC);
    const view = new DataView(out.buffer);
    view.setUint32(MAGIC.length, recordBytes, true);
    view.setBigUint64(MAGIC.length + 4, BigInt(imageBytes), true);
    return out;
}

/**
 * The bytes the tag is made over: the head, the record and the image's hash. Every field has a fixed length or has it
 * stated in the head, so two different sets of fields never give the same bytes.
 * @param record the record's bytes
 * @param image the compressed memory
 */
export async function signedBytes(record: Uint8Array<ArrayBuffer>, image: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
    const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", image));
    const out = new Uint8Array(HEAD + record.length + hash.length);
    out.set(head(record.length, image.length));
    out.set(record, HEAD);
    out.set(hash, HEAD + record.length);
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
    return new Blob([head(record.length, image.length), record, tag, image]);
}

/**
 * Take a file apart by its layout alone. Only the head, the record and the tag are read into memory.
 * @param file the stored file
 * @returns its parts, or null when it is of another layout or is not exactly as long as its head says
 */
export async function splitSnapshot(file: Blob): Promise<SnapshotParts | null> {
    const front = new Uint8Array(await file.slice(0, HEAD).arrayBuffer());
    if (front.length < HEAD || MAGIC.some((b, i) => front[i] !== b)) return null;
    const view = new DataView(front.buffer), length = view.getUint32(MAGIC.length, true), body = HEAD + length + TAG_BYTES;
    if (length > MAX_RECORD_BYTES || BigInt(file.size) !== BigInt(body) + view.getBigUint64(MAGIC.length + 4, true)) return null;
    const rest = new Uint8Array(await file.slice(HEAD, body).arrayBuffer());
    return { record: rest.slice(0, length), tag: rest.slice(length), image: file.slice(body) };
}

/**
 * Open a stored file: its record and its image, or null when it is not one this key signed. The image is read from the
 * file ONCE: the buffer handed back is the one that was checked, and the caller restores from it and from nothing else.
 * @param file the stored file
 * @param verify checks a tag over some bytes (`verifySnapshot`, which is WebCrypto's own check)
 */
export async function openSnapshot(file: Blob, verify: (bytes: Uint8Array<ArrayBuffer>, tag: Uint8Array<ArrayBuffer>) => Promise<boolean>): Promise<{ record: Uint8Array<ArrayBuffer>; tag: Uint8Array<ArrayBuffer>; image: Uint8Array<ArrayBuffer> } | null> {
    const parts = await splitSnapshot(file);
    if (!parts) return null;
    const { record, tag } = parts, image = new Uint8Array(await parts.image.arrayBuffer());
    if (image.length !== parts.image.size) return null;
    return await verify(await signedBytes(record, image), tag) ? { record, tag, image } : null;
}

/** A tag in hex, the name an age mark knows its image by. */
export const tagName = (tag: Uint8Array): string => [...tag].map((b) => b.toString(16).padStart(2, "0")).join("");
