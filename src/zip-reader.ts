// zip-reader.ts — reads an untrusted zip's directory and inflates one entry under a byte bound, for any caller that opens a zip it did not make. No `chrome`, no network.

// Read by hand (end record, central directory, local header), so a caller sees every entry before anything is inflated.
// `readEntries` checks each entry on its own; what must hold between entries (a name listed twice, `nameProblem`, a
// size over all of them) is the caller's, and no CRC is checked: an entry carries the one its directory declares. Callers:
// a wheel's bytes (python/pkg-archive.ts), a workbook's (session/xlsx-read.ts).

import { shownText } from "./python/pkg-card";

/** Bounds on what a zip's directory may hold, whoever reads it. */
export const ZIP_BOUNDS = {
    /** Entries in one archive. */
    entries: 20_000,
    /** Bytes of one entry name. */
    name: 1024,
} as const;

/** A refused zip: `reason` is the class, `why` a short sentence naming the entry. */
export type ZipRefusal = { ok: false; reason: "bad-archive" | "too-large"; why: string };

/** One entry of a zip, as its central directory declares it. */
export type ZipEntry = { name: string; dir: boolean; method: number; csize: number; usize: number; offset: number; crc: number };

/** A malformed-zip refusal with its sentence. */
export const bad = (why: string): ZipRefusal => ({ ok: false, reason: "bad-archive", why });

// Captured when this module is first evaluated: in the readonly worker that is at its import, before the lockdown's
// allow-list strip (lockdown.ts `ALLOWED_GLOBALS`) removes `DecompressionStream` from the worker's global, and
// `unpackWheel` runs after the lockdown. Read at call time it is gone, and every deflated wheel fails to install.
const Inflate: typeof DecompressionStream | undefined = globalThis.DecompressionStream;

/**
 * A name from the wheel as a refusal may quote it: in quotes, each control, bidi or invisible character shown as U+FFFD
 * and listed after it (`pkg-card.ts` `shownText`), so the sentence the model and the person read cannot be reordered or
 * hidden by the name it is about.
 * @param name an entry name or the wheel's filename, as written
 */
export function q(name: string): string {
    const { text, hidden } = shownText(name);
    return `${JSON.stringify(text)}${hidden.length ? ` (hiding ${hidden.join(" ")})` : ""}`;
}

/**
 * The end record's offset, or -1. Searched from the end over the last 65,557 bytes (22 plus a 65,535-byte comment).
 * @param b the archive
 * @param dv a view of `b`
 */
function findEnd(b: Uint8Array, dv: DataView): number {
    const lo = Math.max(0, b.length - 65557);
    for (let i = b.length - 22; i >= lo; i--) {
        if (dv.getUint32(i, true) === 0x06054b50 && i + 22 + dv.getUint16(i + 20, true) <= b.length) return i;
    }
    return -1;
}

/**
 * Whether an entry name is safe: relative, no backslash or control character, no empty, `.` or `..` segment.
 * @param name the name, a trailing `/` (a directory) allowed
 * @returns the problem, or null
 */
export function nameProblem(name: string): string | null {
    if (name === "") return "an entry has an empty name";
    if (name[0] === "/") return `entry ${q(name)} is an absolute path`;
    if (name.includes("\\")) return `entry ${q(name)} has a backslash`;
    // eslint-disable-next-line no-control-regex
    if (/[\u0000-\u001f\u007f]/.test(name)) return `entry ${q(name)} has a control character`;
    const segs = (name.endsWith("/") ? name.slice(0, -1) : name).split("/");
    if (segs.some((s) => s === "" || s === "." || s === "..")) return `entry ${q(name)} has an empty, "." or ".." segment`;
    return null;
}

/**
 * Read the central directory into entries, refusing anything that is not a plain, bounded, unencrypted zip.
 * @param b the archive
 */
export function readEntries(b: Uint8Array): ZipEntry[] | ZipRefusal {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    const end = findEnd(b, dv);
    if (end < 0) return bad("not a zip archive (no end record)");
    const count = dv.getUint16(end + 10, true);
    const cdSize = dv.getUint32(end + 12, true);
    const cdOff = dv.getUint32(end + 16, true);
    if (count === 0xffff || cdSize === 0xffffffff || cdOff === 0xffffffff || (end >= 20 && dv.getUint32(end - 20, true) === 0x07064b50)) {
        return bad("zip64 archives are not accepted");
    }
    if (dv.getUint16(end + 4, true) !== 0 || dv.getUint16(end + 6, true) !== 0 || dv.getUint16(end + 8, true) !== count) return bad("multi-part zip archives are not accepted");
    if (count > ZIP_BOUNDS.entries) return bad(`the archive has ${count} entries, over ${ZIP_BOUNDS.entries}`);
    if (cdOff + cdSize > end) return bad("the central directory runs past the archive");
    const out: ZipEntry[] = [];
    const dec = new TextDecoder("utf-8", { fatal: true });
    let p = cdOff;
    for (let i = 0; i < count; i++) {
        if (p + 46 > cdOff + cdSize || dv.getUint32(p, true) !== 0x02014b50) return bad(`central directory entry ${i} is malformed`);
        const made = dv.getUint16(p + 4, true);
        const flags = dv.getUint16(p + 8, true);
        const method = dv.getUint16(p + 10, true);
        const crc = dv.getUint32(p + 16, true);
        const csize = dv.getUint32(p + 20, true);
        const usize = dv.getUint32(p + 24, true);
        const nameLen = dv.getUint16(p + 28, true);
        const extra = dv.getUint16(p + 30, true);
        const comment = dv.getUint16(p + 32, true);
        const ext = dv.getUint32(p + 38, true);
        const offset = dv.getUint32(p + 42, true);
        if (nameLen > ZIP_BOUNDS.name) return bad(`central directory entry ${i} has a name of ${nameLen} bytes`);
        if (p + 46 + nameLen + extra + comment > cdOff + cdSize) return bad(`central directory entry ${i} runs past the directory`);
        let name: string;
        try {
            name = dec.decode(b.subarray(p + 46, p + 46 + nameLen));
        } catch {
            return bad(`central directory entry ${i} has a name that is not UTF-8`);
        }
        if (csize === 0xffffffff || usize === 0xffffffff || offset === 0xffffffff) return bad(`entry ${q(name)} needs zip64`);
        if (flags & 0x41) return bad(`entry ${q(name)} is encrypted`);
        if (method !== 0 && method !== 8) return bad(`entry ${q(name)} uses compression method ${method}`);
        if (method === 0 && csize !== usize) return bad(`stored entry ${q(name)} declares two sizes`);
        if (made >>> 8 === 3) {
            const type = (ext >>> 16) & 0o170000;
            if (type !== 0 && type !== 0o100000 && type !== 0o040000) return bad(`entry ${q(name)} is not a regular file or directory`);
        }
        const dir = name.endsWith("/");
        if (dir && usize !== 0) return bad(`directory entry ${q(name)} has content`);
        if (offset + 30 > cdOff) return bad(`entry ${q(name)} starts past the archive's data`);
        out.push({ name, dir, method, csize, usize, offset, crc });
        p += 46 + nameLen + extra + comment;
    }
    return out;
}

/** The most bytes of a stored entry handed over at once; a compressed one comes in the platform's own pieces. */
const PIECE = 64 * 1024;

/**
 * Inflate one entry from its local header piece by piece, under a byte bound, for a caller that must not hold it whole:
 * the pieces add up to exactly the bytes it declares, or the answer is a refusal and what was handed over is not to be used.
 * @param b the archive
 * @param e the entry
 * @param max what it may inflate to, whatever it declares
 * @param take called with each piece in order; a refusal it returns ends the read with that refusal
 * @returns null when the whole entry was handed over, else the refusal
 */
export async function inflatePieces(b: Uint8Array, e: ZipEntry, max: number, take: (piece: Uint8Array) => ZipRefusal | void): Promise<ZipRefusal | null> {
    const dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (dv.getUint32(e.offset, true) !== 0x04034b50) return bad(`entry ${q(e.name)} has no local header`);
    const start = e.offset + 30 + dv.getUint16(e.offset + 26, true) + dv.getUint16(e.offset + 28, true);
    if (start + e.csize > b.length) return bad(`entry ${q(e.name)} runs past the archive`);
    if (e.usize > max) return { ok: false, reason: "too-large", why: `${q(e.name)} declares ${e.usize} bytes, over ${max}` };
    const data = b.subarray(start, start + e.csize);
    let n = 0;
    if (e.method === 0) {
        for (; n < data.length; n += PIECE) { const no = take(data.subarray(n, n + PIECE)); if (no) return no; }
        n = data.length;
    } else {
        if (!Inflate) return bad(`entry ${q(e.name)} is compressed, and this realm has no DecompressionStream`);
        const ds = new Inflate("deflate-raw");
        const w = ds.writable.getWriter();
        w.write(data as Uint8Array<ArrayBuffer>).catch(() => {});
        w.close().catch(() => {});
        const r = ds.readable.getReader();
        for (;;) {
            let got: ReadableStreamReadResult<Uint8Array>;
            try { got = await r.read(); } catch { return bad(`entry ${q(e.name)} is not valid deflate data`); }
            if (got.done) break;
            n += got.value.length;
            const no = n > e.usize || n > max
                ? { ok: false as const, reason: "too-large" as const, why: `${q(e.name)} inflates past its declared ${e.usize} bytes` }
                : take(got.value);
            if (no) { await r.cancel().catch(() => {}); return no; }
        }
    }
    return n === e.usize ? null : bad(`entry ${q(e.name)} is not the size it declares`);
}

/**
 * Inflate one entry whole, under a byte bound: exactly the bytes it declares, or a refusal.
 * @param b the archive
 * @param e the entry
 * @param max what it may inflate to, whatever it declares
 */
export async function inflateEntry(b: Uint8Array, e: ZipEntry, max: number): Promise<Uint8Array | ZipRefusal> {
    const chunks: Uint8Array[] = [];
    let n = 0;
    const refused = await inflatePieces(b, e, max, (piece) => { chunks.push(piece); n += piece.length; });
    if (refused) return refused;
    const bytes = new Uint8Array(n);
    let o = 0;
    for (const c of chunks) {
        bytes.set(c, o);
        o += c.length;
    }
    return bytes;
}
