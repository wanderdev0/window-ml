// crc32.ts — the CRC-32 a zip and a PNG carry, over bytes that may come in pieces.

const TABLE = /* @__PURE__ */ Uint32Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
});

/**
 * The CRC-32 of the bytes so far followed by `bytes`.
 * @param crc the CRC of what came before; 0 at the start
 * @param bytes the next piece
 */
export function crc32Update(crc: number, bytes: Uint8Array): number {
    let c = ~crc;
    for (let i = 0; i < bytes.length; i++) c = TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8);
    return ~c >>> 0;
}

/** The CRC-32 of `bytes`. */
export const crc32 = (bytes: Uint8Array): number => crc32Update(0, bytes);
