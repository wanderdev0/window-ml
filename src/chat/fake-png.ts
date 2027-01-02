// fake-png.ts — a small PNG drawn from nothing, as a data URL, for the fake host's thumbnails and the tests' fixtures.

// No compression library and no downloaded picture: the pixels go in as stored (uncompressed) deflate blocks, which every
// decoder reads. Only for a picture of a few thousand pixels at most.

import { crc32 } from "../crc32";

/** The Adler-32 checksum a zlib stream ends with. */
function adler32(b: Uint8Array): number {
    let a = 1, s = 0;
    for (const v of b) { a = (a + v) % 65521; s = (s + a) % 65521; }
    return ((s << 16) | a) >>> 0;
}

const u32 = (n: number): number[] => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: Uint8Array): number[] {
    const body = new Uint8Array(4 + data.length);
    for (let i = 0; i < 4; i++) body[i] = type.charCodeAt(i);
    body.set(data, 4);
    return [...u32(data.length), ...body, ...u32(crc32(body))];
}

/**
 * A PNG of `w` x `h` pixels, a soft gradient from `from` to `to` (RGB triples) with a hill of the second colour, as a
 * `data:image/png;base64,` URL.
 * @param w width in px, at most 255 so the picture stays a few KB
 * @param h height in px
 */
export function fakePng(w: number, h: number, from: readonly [number, number, number], to: readonly [number, number, number]): string {
    const raw = new Uint8Array(h * (1 + w * 3));
    let i = 0;
    for (let y = 0; y < h; y++) {
        raw[i++] = 0;
        for (let x = 0; x < w; x++) {
            const hill = y >= h * 0.62 - Math.sin((x / w) * Math.PI * 2) * h * 0.14;
            const t = hill ? 0.2 + 0.6 * (x / w) : y / h;
            for (let c = 0; c < 3; c++) raw[i++] = Math.round(hill ? to[c] * (1 - t * 0.4) : from[c] + (to[c] - from[c]) * t * 0.5);
        }
    }
    const blocks: number[] = [0x78, 0x01];
    for (let at = 0; at < raw.length; at += 65535) {
        const part = raw.subarray(at, Math.min(raw.length, at + 65535));
        blocks.push(at + part.length >= raw.length ? 1 : 0, part.length & 255, part.length >> 8, ~part.length & 255, (~part.length >> 8) & 255, ...part);
    }
    blocks.push(...u32(adler32(raw)));
    const head = new Uint8Array([...u32(w), ...u32(h), 8, 2, 0, 0, 0]);
    const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...chunk("IHDR", head), ...chunk("IDAT", new Uint8Array(blocks)), ...chunk("IEND", new Uint8Array(0))]);
    let bin = "";
    for (const v of png) bin += String.fromCharCode(v);
    return `data:image/png;base64,${btoa(bin)}`;
}

/** A bar chart of three fares (HV 96, TP 118, KL 131), 420 x 220: the figure the demo sessions' plotting steps show. */
export const FARES_PLOT = "data:image/png;base64,"
    + "iVBORw0KGgoAAAANSUhEUgAAAaQAAADcBAMAAADNZMgeAAAAMFBMVEX////19fbh4+XAw8igpaxgpfqfpKuco6+Rl5+BjPiFjJX0crZmbnpOV2"
    + "U+R1c3QVEY8LD9AAADE0lEQVR42u3dT0iTcRzH8c+zLcJwY5LKTu2PXkzLmV2CWgPp6EXw2iWqUxAYBEXkyUN1kG5BB+nQoSgQj0atGQgSOlI6"
    + "GK7prIPNjI0oaevpkB4bPsae6Y/3+yQ8e9he/J7n93zdZRIRERERERERUV26uk8/t8e8pYAECRIkSJAgQTKD1F+IGDa2et81p9QYt54VImqMG7"
    + "FKDecLHqtX3pauMavXiFXy2nZRfjsuhcb8thGrVAlbAZUCku/zaClgxPbgXbaLJySp3DpuyI5X8fcExiQdSq43mbKJ/3gU+ipp835L1vG5vr1J"
    + "qtxcaJdUmXx/kq9TGIggGU2qzRBaz+1hawiVpuTLpo1Ypa0hVIfj6uibqfW7ufFc8pZUCvhTPXrrytXlc2UIXZFKgTZF57X0PX+t2msnqxw7t4"
    + "dWaVml5Ozfv3tjXSbcS9tDqCT1f0xHTNgetoZQSZqIJnIG3EvbQ6gkTS+uTphA0kSzVMpIx1SOMRBBggQJEqR6PZceVDl2mVWCBMlAkgvfibhN"
    + "OtV3R1cKQc/svDGb+MiZL20Xu0ZvDZVNIZ09bUc/PV9LRl4Zc+Gll63cr4HWpu7ZKVNWKRG22yuTKTt2wR/8ZsYqvX5jrWmoM/NyLhM0Zce7Eb"
    + "2dT3cMr/R050zZ8aYX85XCi5D3w2rCFFI5Jg1IlZgYiCBBggQJUt2eS4NVjj1llSBBggQJEiRIkCBBggQJEiRIkCBBggQJEiRIkCBBggQJEiRI"
    + "kCBBggQJEiRIkCBBggQJEiRIkCBBggQJEiRIkCBBggQJEiRIkCBBggQJEiRIkCBBggQJ0n9k/fvQ9X0F2RwVERHtaOcvype6Jz3Z+Slztl3csB"
    + "ccvEk46M2Hg66SuiNW3sE5/rhWdDzuhJRI7oq0++lhKeJZd3pO1slH9D5OuTwQ/Rw+mHF6Tizn4MWdD928l2zbTnmKR+LOLjyH91IhJRcvvJJ1"
    + "QL8XwhmnZzn6FdTBkOuT+Mjd2l4Lc5cibpPmj9b4+p4Zd5u0nq31/wsN2rCTjAFEREREREREREQG9gcNormjtFacvwAAAABJRU5ErkJggg==";
