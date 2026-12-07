// bytes-b64.ts — bytes to base64 and back, with no imports: one copy for every bundle that has to put bytes in JSON.

/** Base64 of bytes, in chunks (one spread of a whole file would overflow the stack); takes a `Uint8Array`, any other view over bytes, or an `ArrayBuffer`, and encodes exactly the bytes the view covers. */
export function bytesToB64(bytes: ArrayBufferView | ArrayBuffer): string {
    const u8 = ArrayBuffer.isView(bytes) ? new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength) : new Uint8Array(bytes);
    let bin = "";
    for (let i = 0; i < u8.length; i += 0x8000) bin += String.fromCharCode(...u8.subarray(i, i + 0x8000));
    return btoa(bin);
}

/** The bytes of a base64 string, or null if it is not valid base64. */
export function b64ToBytes(b64: string): Uint8Array | null {
    try {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
    } catch { return null; }
}
