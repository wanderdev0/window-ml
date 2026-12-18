// ml-fs-handle.ts — `ml.fs`'s `FileHandle`: Node's open file over the reader's channel, for reading, or for writing in one transaction that lands at its close.

import type { FsTransport, FsOp, ReaderStat, Stats } from "./ml-fs";
import { B64, Encoding, codeError, ML_FS_READFILE_MAX, abortError, ML_FS_READ_MAX, nodeError, noCallback, encodingOf, decode, toB64, asNodeError } from "./ml-fs-node";

const B64_INDEX = new Map([...B64].map((c, i) => [c, i]));

/** A base64 payload as bytes. */
function fromB64(s: string): Uint8Array {
    const t = s.replace(/=+$/, "");
    const out = new Uint8Array(Math.floor(t.length * 3 / 4));
    let bits = 0, n = 0, at = 0;
    for (const c of t) {
        bits = (bits << 6) | (B64_INDEX.get(c) ?? 0); n += 6;
        if (n >= 8) { n -= 8; out[at++] = (bits >> n) & 0xff; }
    }
    return out;
}

/** A string as the bytes Node's `Buffer.from(s, encoding)` gives. */
function encode(s: string, enc: Encoding): Uint8Array {
    if (enc === "utf8" || enc === "utf-8") return new TextEncoder().encode(s);
    if (enc === "latin1") return Uint8Array.from(s, (c) => c.charCodeAt(0) & 0xff);
    if (enc === "base64") return fromB64(s.replace(/[^A-Za-z0-9+/]/g, ""));
    // hex: pairs up to the first that is not one, as Node's.
    const out: number[] = [];
    for (let i = 0; i + 1 < s.length; i += 2) {
        const b = parseInt(s.slice(i, i + 2), 16);
        if (!/^[0-9a-fA-F]{2}$/.test(s.slice(i, i + 2))) break;
        out.push(b);
    }
    return Uint8Array.from(out);
}

/** Bytes for a write: a string in `enc`, or a view's own bytes (never copied until the channel encodes them). */
function bytesOf(data: unknown, enc: Encoding): Uint8Array {
    if (typeof data === "string") return encode(data, enc);
    if (ArrayBuffer.isView(data)) return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
    throw codeError("ERR_INVALID_ARG_TYPE", `The "data" argument must be of type string or an instance of Buffer, TypedArray, or DataView. Received ${data === null ? "null" : typeof data}`, TypeError);
}

/** What a `FileHandle` asks of the `ml.fs` it belongs to: its channel, its stat, and where a write handle's abort is kept. */
export interface FsCore {
    /** One channel call, its failure as the reader's. */
    call: FsTransport;
    /** One channel call for a call that names `path`, its failure as Node's error for `syscall`. */
    ask: <T>(op: FsOp, args: unknown[], syscall: string, path?: string) => Promise<T>;
    /** Node's `Stats` for a node, its mode as this `ml.fs` writes. */
    statsOf: (s: ReaderStat) => Stats;
    /** Handles open for writing, each with its transaction's abort. */
    aborters: WeakMap<object, () => Promise<void>>;
}

/** Read `fd` from `position` to its end, refusing past `ML_FS_READFILE_MAX`; `signal` is checked between chunks. */
async function readAll(core: FsCore, fd: number, from: number, size: number, given: string | undefined, signal?: AbortSignal): Promise<Uint8Array> {
    if (size - from > ML_FS_READFILE_MAX)
        throw codeError("ERR_FS_FILE_TOO_LARGE", `File size (${size}) is greater than ${ML_FS_READFILE_MAX / 1024 / 1024} MiB, the most ml.fs.readFile returns whole: read it by range with ml.fs.open() and handle.read(), or line by line with handle.readLines().`, RangeError);
    const parts: Uint8Array[] = [];
    let pos = from, total = 0;
    for (;;) {
        if (signal?.aborted) throw abortError();
        const r = await core.ask<{ n: number; b64: string }>("read", [fd, pos, ML_FS_READ_MAX], "read", given);
        if (!r.n) break;
        const b = fromB64(r.b64).subarray(0, r.n);
        parts.push(b); pos += r.n; total += r.n;
        if (total > ML_FS_READFILE_MAX) throw codeError("ERR_FS_FILE_TOO_LARGE", `File size is greater than ${ML_FS_READFILE_MAX / 1024 / 1024} MiB.`, RangeError);
    }
    const out = new Uint8Array(total);
    let at = 0;
    for (const p of parts) { out.set(p, at); at += p.length; }
    return out;
}

/** What a handle opened for writing holds: its transaction, the path as written, and how it reads and writes. */
export interface Writing { txn: number; given: string; read: boolean; append: boolean }

/**
 * Node's `FileHandle`: its own position, and EBADF once closed. Opened for writing, its writes go to the file's
 * pending part, which a read through it sees and which lands at `close` (one transaction), or not at all.
 */
export class FileHandle {
    readonly fd: number;
    readonly #core: FsCore;
    #pos = 0; #closed = false; #size: number;
    readonly #dir: boolean; readonly #w: Writing | null;
    constructor(core: FsCore, fd: number, size: number, dir: boolean, w: Writing | null = null) {
        this.#core = core; this.fd = fd; this.#size = size; this.#dir = dir; this.#w = w;
        if (w) core.aborters.set(this, async () => {
            if (this.#closed) return;
            this.#closed = true;
            await core.call("abortTx", [w.txn]).catch(() => undefined);
        });
    }
    #live(syscall: string): void {
        if (this.#closed) throw nodeError("EBADF", syscall);
        if (this.#dir) throw nodeError("EISDIR", syscall);
        if (syscall === "read" && this.#w && !this.#w.read) throw nodeError("EBADF", syscall);
    }
    /** The open writer, or EBADF: a handle opened for reading does not write. */
    #writer(syscall: string): Writing {
        if (this.#closed || !this.#w) throw nodeError("EBADF", syscall);
        return this.#w;
    }
    /** Node's three forms: `(buffer, offset?, length?, position?)`, `(buffer, options)`, `(options?)`. */
    async read(a?: unknown, b?: unknown, c?: unknown, d?: unknown): Promise<{ bytesRead: number; buffer: Uint8Array }> {
        noCallback("read", [a, b, c, d].filter((x) => x !== undefined));
        let buffer: Uint8Array, offset: number, length: number, position: unknown;
        if (ArrayBuffer.isView(a)) {
            buffer = new Uint8Array(a.buffer, a.byteOffset, a.byteLength);
            if (b && typeof b === "object") {
                const o = b as { offset?: number; length?: number; position?: unknown };
                offset = o.offset ?? 0; length = o.length ?? buffer.byteLength - offset; position = o.position ?? null;
            } else { offset = (b as number) ?? 0; length = (c as number) ?? buffer.byteLength - offset; position = d ?? null; }
        } else {
            const o = (a ?? {}) as { buffer?: ArrayBufferView; offset?: number; length?: number; position?: unknown };
            const v = o.buffer ?? new Uint8Array(16384);
            buffer = new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
            offset = o.offset ?? 0; length = o.length ?? buffer.byteLength - offset; position = o.position ?? null;
        }
        if (!Number.isInteger(offset) || offset < 0 || offset > buffer.byteLength) throw codeError("ERR_OUT_OF_RANGE", `The value of "offset" is out of range. It must be >= 0 && <= ${buffer.byteLength}. Received ${offset}`, RangeError);
        if (!Number.isInteger(length) || length < 0 || offset + length > buffer.byteLength) throw codeError("ERR_OUT_OF_RANGE", `The value of "length" is out of range. It must be >= 0 && <= ${buffer.byteLength - offset}. Received ${length}`, RangeError);
        this.#live("read");
        if (length === 0) return { bytesRead: 0, buffer };
        const at = typeof position === "bigint" ? Number(position) : typeof position === "number" && position >= 0 ? position : null;
        const r = await this.#core.ask<{ n: number; b64: string }>("read", [this.fd, at ?? this.#pos, Math.min(length, ML_FS_READ_MAX)], "read", this.#w?.given);
        const bytes = r.n ? fromB64(r.b64).subarray(0, r.n) : new Uint8Array(0);
        buffer.set(bytes, offset);
        if (at === null) this.#pos += bytes.length;
        return { bytesRead: bytes.length, buffer };
    }
    /** The rest of the file from this handle's position, as `readFile` gives it. */
    async readFile(options?: unknown): Promise<Uint8Array | string> {
        noCallback("readFile", [options]);
        const enc = encodingOf(options);
        this.#live("read");
        const b = await readAll(this.#core, this.fd, this.#pos, this.#size, this.#w?.given, (options as { signal?: AbortSignal })?.signal);
        this.#pos += b.length;
        return enc ? decode(b, enc) : b;
    }
    /**
     * The file's lines, read chunk by chunk from this handle's position; `\n`, `\r\n` and a lone `\r` end a line, as
     * Node's readline does, and the handle closes at the end. The handle's version was pinned at open, so a file
     * written meanwhile does not make it longer: the iteration always ends.
     */
    readLines(options?: unknown): AsyncIterableIterator<string> {
        const enc = encodingOf(options ?? "utf8") ?? "utf8";
        const self = this;
        async function* lines(): AsyncGenerator<string> {
            const td = enc === "utf8" || enc === "utf-8" ? new TextDecoder("utf-8", { ignoreBOM: true }) : null;
            let carry = "";
            try {
                for (;;) {
                    const { bytesRead, buffer } = await self.read({ buffer: new Uint8Array(ML_FS_READ_MAX) });
                    const text = bytesRead ? (td ? td.decode(buffer.subarray(0, bytesRead), { stream: true }) : decode(buffer.subarray(0, bytesRead), enc)) : (td ? td.decode() : "");
                    carry += text;
                    // A `\r` at the end may be the first half of `\r\n`: held until the next chunk says.
                    const parts = carry.split(/\r\n|\n|\r(?!$)/);
                    carry = parts.pop() ?? "";
                    if (!bytesRead && carry.endsWith("\r")) carry = carry.slice(0, -1) + "\n";
                    for (const l of parts) yield l;
                    if (!bytesRead) break;
                }
                const rest = carry.split(/\r\n|\n|\r/);
                if (rest[rest.length - 1] === "") rest.pop();
                for (const l of rest) yield l;
            } finally { await self.close(); }
        }
        return lines();
    }
    async stat(): Promise<Stats> {
        if (this.#closed) throw nodeError("EBADF", "fstat");
        return this.#core.statsOf(await this.#core.ask<ReaderStat>("fstat", [this.fd], "fstat"));
    }
    /** `bytes` at `at` (the end when appending), chunk by chunk; `signal` is checked between chunks. */
    async #put(bytes: Uint8Array, at: number | null, signal?: AbortSignal): Promise<number> {
        const w = this.#writer("write");
        let pos = w.append ? this.#size : at ?? this.#pos;
        for (let off = 0; off < bytes.length; off += ML_FS_READ_MAX) {
            if (signal?.aborted) throw abortError();
            const chunk = bytes.subarray(off, off + ML_FS_READ_MAX);
            await this.#core.ask("write", [this.fd, pos, toB64(chunk)], "write", w.given);
            pos += chunk.length;
            this.#size = Math.max(this.#size, pos);
        }
        if (w.append || at === null) this.#pos = pos;
        return bytes.length;
    }
    /**
     * Node's forms: `(buffer, offset?, length?, position?)`, `(buffer, options)`, and `(string, position?, encoding?)`.
     * A position of null writes at the handle's own and moves it; a handle opened to append writes at the end.
     */
    async write(data: unknown, b?: unknown, c?: unknown, d?: unknown): Promise<{ bytesWritten: number; buffer: unknown }> {
        noCallback("write", [data, b, c, d].filter((x) => x !== undefined));
        const posOf = (p: unknown) => (typeof p === "bigint" ? Number(p) : typeof p === "number" && p >= 0 ? p : null);
        if (typeof data === "string") {
            const enc = encodingOf(typeof c === "string" ? c : typeof b === "string" ? b : undefined) ?? "utf8";
            this.#writer("write");
            return { bytesWritten: await this.#put(encode(data, enc), posOf(typeof b === "string" ? null : b)), buffer: data };
        }
        const v = bytesOf(data, "utf8");
        let offset: number, length: number, position: unknown;
        if (b && typeof b === "object") {
            const o = b as { offset?: number; length?: number; position?: unknown };
            offset = o.offset ?? 0; length = o.length ?? v.byteLength - offset; position = o.position ?? null;
        } else { offset = (b as number) ?? 0; length = (c as number) ?? v.byteLength - offset; position = d ?? null; }
        if (!Number.isInteger(offset) || offset < 0 || offset > v.byteLength) throw codeError("ERR_OUT_OF_RANGE", `The value of "offset" is out of range. It must be >= 0 && <= ${v.byteLength}. Received ${offset}`, RangeError);
        if (!Number.isInteger(length) || length < 0 || offset + length > v.byteLength) throw codeError("ERR_OUT_OF_RANGE", `The value of "length" is out of range. It must be >= 0 && <= ${v.byteLength - offset}. Received ${length}`, RangeError);
        this.#writer("write");
        return { bytesWritten: await this.#put(v.subarray(offset, offset + length), posOf(position)), buffer: data };
    }
    /** `data` (a string, bytes, or an iterable of them) from the handle's position, as Node's `filehandle.writeFile`. */
    async writeFile(data: unknown, options?: unknown): Promise<void> {
        noCallback("writeFile", [data, options]);
        const o = (typeof options === "string" ? { encoding: options } : options ?? {}) as { encoding?: unknown; signal?: AbortSignal };
        const enc = encodingOf(o.encoding) ?? "utf8";
        this.#writer("write");
        if (o.signal?.aborted) throw abortError();
        const iterable = typeof data !== "string" && !ArrayBuffer.isView(data) && data !== null && typeof data === "object"
            && (Symbol.asyncIterator in data || Symbol.iterator in data);
        if (!iterable) { await this.#put(bytesOf(data, enc), null, o.signal); return; }
        for await (const part of data as AsyncIterable<unknown>) await this.#put(bytesOf(part, enc), null, o.signal);
    }
    /** As `writeFile`: Node's `filehandle.appendFile` is the same call, the handle's flags deciding where it lands. */
    async appendFile(data: unknown, options?: unknown): Promise<void> { return this.writeFile(data, options); }
    /** The file cut or zero-filled to `len` bytes; the handle's position stays. */
    async truncate(len: unknown = 0): Promise<void> {
        const w = this.#writer("ftruncate");
        const n = typeof len === "number" && len > 0 ? Math.floor(len) : 0;
        await this.#core.ask("truncate", [this.fd, n], "ftruncate", w.given);
        this.#size = n;
    }
    /** Nothing to flush: what was written lands at `close`, which is when another open sees it. */
    async sync(): Promise<void> { if (this.#closed) throw nodeError("EBADF", "fsync"); }
    async datasync(): Promise<void> { if (this.#closed) throw nodeError("EBADF", "fdatasync"); }
    /**
     * Closes the handle; closing it again resolves, as Node's does. A handle opened for writing commits here: the
     * file lands, or the commit's error (ENOSPC, EACCES, …) is thrown with the path and the file is as it was.
     */
    async close(): Promise<void> {
        if (this.#closed) return;
        this.#closed = true;
        if (this.#w) {
            const { txn, given } = this.#w;
            try {
                await this.#core.call("closeWrite", [this.fd]);
                await this.#core.call("commitTx", [txn]);
            } catch (e) {
                await this.#core.call("abortTx", [txn]).catch(() => undefined);
                throw asNodeError(e, "close", given);
            }
            return;
        }
        if (!this.#dir) await this.#core.ask("close", [this.fd], "close");
    }
    async [Symbol.asyncDispose](): Promise<void> { await this.close(); }
}
