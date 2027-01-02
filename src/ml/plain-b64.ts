// plain-b64.ts — base64 with no use of `atob` or `btoa`, for code that runs in an exec's world, whose globals a script may have replaced.

/** The base64 alphabet. Coded here rather than with `atob`/`btoa`: the world's globals are not this module's to rely on. */
export const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/** Bytes as base64, as Node's `Buffer.toString("base64")` writes them. */
export function toB64(b: Uint8Array): string {
    let s = "";
    for (let i = 0; i < b.length; i += 3) {
        const x = (b[i] << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
        s += B64[(x >> 18) & 63] + B64[(x >> 12) & 63] + (i + 1 < b.length ? B64[(x >> 6) & 63] : "=") + (i + 2 < b.length ? B64[x & 63] : "=");
    }
    return s;
}

const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** A base64 payload as bytes. */
export function fromB64(s: string): Uint8Array {
    const t = s.replace(/=+$/, "");
    const out = new Uint8Array(Math.floor(t.length * 3 / 4));
    let bits = 0, n = 0, at = 0;
    for (const c of t) {
        bits = (bits << 6) | (B64_INDEX.get(c) ?? 0); n += 6;
        if (n >= 8) { n -= 8; out[at++] = (bits >> n) & 0xff; }
    }
    return out;
}
