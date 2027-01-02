// snapshot-image.ts — what the Python worker does to save its interpreter as bytes and to become that interpreter again.
//
// The route, measured in notebooks/python-snapshot/README.md: a fresh worker repeats the saved worker's boot and loads,
// is compared with what the image says of them, and only then has its whole memory overwritten. Memory is all an image
// holds, so what JS keeps beside it is described in an `ImageState` and repaired: the function table's late slots, the
// JS references Python holds (hiwire) and the open descriptors. Which worker, when, and whether the bytes can be trusted
// are not decided here: the offscreen document has checked the MAC before it hands anything over (snapshot-key.ts).

// Taken as the module loads: the lockdown strips the global scope later, and an approved cell can replace what is left.
const { CompressionStream: Gzip, DecompressionStream: Gunzip } = globalThis;

/** The parts of Pyodide's module this uses. They are not public API; the worker takes them before its lockdown. */
export interface ImageModule {
    HEAP8: Int8Array; HEAPU32: Uint32Array;
    growMemory(bytes: number): unknown;
    wasmTable: { length: number; get(i: number): unknown; set(i: number, f: unknown): void; grow(n: number): number };
    /** The linker's next slot for a function: one freed earlier, or a new one at the end. */
    getEmptyTableSlot(): number;
    LDSO: { loadedLibsByHandle: Record<string, { name: string }>; loadedLibsByName: Record<string, { name: string; exports?: Record<string, unknown> }> };
    __hiwire_get(i: number): unknown; __hiwire_set(i: number, v: unknown): void;
    __hiwire_immortal_get(i: number): unknown; __hiwire_immortal_add(v: unknown): unknown;
    FS: { streams: unknown[]; createStream(s: unknown, fd: number): unknown; lookupPath(p: string): { node: unknown }; ErrnoError: new (n: number) => Error };
}

/** Where a boot and its loads put things: equal in two workers, or one's memory means nothing in the other. */
export interface Layout {
    /** The function table's length. */
    table: number;
    /** Each open handle on a library, by address: the library's name, where its data starts and where its table slots
     *  start (0 and 0 on a second handle). Then each library with no handle, loaded because another needs it. */
    libs: [name: string, memoryBase: number, tableBase: number][];
    /** The addresses of the Python objects the boot handed to JS, `__main__`'s namespace first. */
    handed: number[];
    /** How many JS references the boot left Python holding, and how many strings it had interned. */
    refs: number; interned: number;
}

/** One JS reference Python holds: the boot's own, a plain value, one the boot handed over by name, or one that is lost. */
export type RefState = "boot" | { value: string | number | boolean | null } | { odd: "undefined" | "NaN" | "Infinity" | "-Infinity" | "-0" } | { big: string } | { name: string } | { lost: string };

/** What an image's memory needs beside it. Plain JSON: it is part of the signed record. */
export interface ImageState {
    /** The layout at the end of the boot, before any cell. */
    layout: Layout;
    /** Memory size in bytes, which is the image's length before compression. */
    heap: number;
    /** The table slots added since the boot, in order: the library and the export each holds, or null for an empty one. */
    table: ([lib: string, symbol: string] | null)[];
    /** The handles opened since the boot, on libraries the boot had loaded: every first import of a compiled module opens one. */
    handles: [address: number, lib: string][];
    refs: RefState[];
    /** The strings interned since the boot. */
    interned: string[];
    /** The open descriptors. */
    fds: number[];
}

/** A worker at the end of its boot: kept for its life, and what both a save and a restore are measured from. */
export interface BootState {
    /** Whether a function-table slot of the boot was written since. */
    rewritten: () => boolean;
    layout: Layout; libs: ReadonlySet<object>; handles: ReadonlySet<string>; refs: readonly unknown[]; names: ReadonlyMap<string, unknown>;
}

/** The Python objects JS holds through a proxy since the watch began ({@link watchProxies}). */
export interface ProxyWatch {
    /** The address of each one still held, in the order they were made. */
    addresses(): number[];
    /** Stop adding new ones. Those already seen are kept for the worker's life. */
    stop(): void;
}

/** What {@link watchProxies} needs of Pyodide's module. */
export interface ProxyModule { pyproxy_new(ptr: number, ...rest: unknown[]): object; PyProxy_getAttrsQuiet(p: object): { shared: { ptr: number } } }

/**
 * Note every Python object handed to JS from now on, whoever asks for it. Called right after Pyodide loads, before the
 * cell gate takes `pyproxy_new` for itself.
 *
 * Each proxy is kept, never only its address: Pyodide gives up a proxy's reference when JS collects it, and after a
 * restore that would be one reference too few in the image's memory, which has its own count.
 */
export function watchProxies(m: ProxyModule): ProxyWatch {
    const make = m.pyproxy_new, seen: object[] = [];
    let on = true;
    m.pyproxy_new = function (this: unknown, ptr: number, ...rest: unknown[]) {
        const p = make.call(this, ptr, ...rest);
        if (on) seen.push(p);
        return p;
    };
    return {
        addresses: () => seen.flatMap((p) => { try { const { ptr } = m.PyProxy_getAttrsQuiet(p).shared; return ptr ? [ptr] : []; } catch { return []; } }),   // it throws for a destroyed one
        stop() { on = false; },
    };
}

/** The interned strings Pyodide's own start makes before index 7 are not readable; every later one is. */
const FIRST_INTERNED = 7;

/** Every value a hiwire getter gives from `from` on. It throws past the last one, and that is the only way to see the end. */
function readAll(get: (i: number) => unknown, from = 0): unknown[] {
    const out: unknown[] = [];
    for (let i = from; ; i++) { try { out.push(get(i)); } catch { return out; } }
}
const refsNow = (m: ImageModule) => readAll((i) => m.__hiwire_get(i));
const internedNow = (m: ImageModule) => readAll((i) => m.__hiwire_immortal_get(i), FIRST_INTERNED);
const openFds = (m: ImageModule) => m.FS.streams.flatMap((s, fd) => (s ? [fd] : []));

/** Every library loaded now, each once: one library can stand under two paths (shared-packages.ts) and have several handles. */
const librariesNow = (m: ImageModule) => new Set<{ name: string }>([...Object.values(m.LDSO.loadedLibsByHandle), ...Object.values(m.LDSO.loadedLibsByName)]);

/** Where the linker put each library ({@link Layout.libs}). */
function placesNow(m: ImageModule): Layout["libs"] {
    const open = Object.entries(m.LDSO.loadedLibsByHandle), held = new Set(open.map(([, d]) => d));
    return [
        ...open.map(([h, d]): Layout["libs"][number] => [d.name, m.HEAPU32[(Number(h) + 12) >> 2], m.HEAPU32[(Number(h) + 20) >> 2]]),
        ...[...librariesNow(m)].filter((d) => !held.has(d)).map((d): Layout["libs"][number] => [d.name, 0, 0]),
    ];
}

/**
 * Make every function the run adds land past the boot's end of the table, where {@link describeImage} looks. The linker
 * gives a slot the boot freed to the next function that needs one, so those are all taken here, and not used: both
 * workers take the same ones. A slot the boot still held can be freed later and given again, which is noted.
 * @returns whether a slot below the end was written since
 */
function closeTable(m: ImageModule): () => boolean {
    const t = m.wasmTable, before = t.length, set = t.set;
    while (m.getEmptyTableSlot() < before);   // with none free it grows the table, and gives the slot it added
    const end = t.length;
    let low = false;
    t.set = function (this: unknown, i: number, f: unknown) { if (i < end) low = true; return set.call(t, i, f); };
    return () => low;
}

/**
 * Note where the boot left things. Called once, after the lockdown and before any cell.
 * @param handed the addresses of the Python objects JS keeps from the boot, `__main__`'s namespace first
 * @param names the JS objects a saved reference may be bound to again, by name: nothing else is ever looked up
 */
export function bootState(m: ImageModule, handed: number[], names: ReadonlyMap<string, unknown> = new Map()): BootState {
    const rewritten = closeTable(m), refs = refsNow(m);
    return { rewritten, libs: librariesNow(m), handles: new Set(Object.keys(m.LDSO.loadedLibsByHandle)), layout: { table: m.wasmTable.length, libs: placesNow(m), handed, refs: refs.length, interned: internedNow(m).length }, refs, names };
}

/** The first difference between an image's layout and this worker's, in words for the log, or null when they are equal. */
export function layoutDiff(image: Layout, here: Layout): string | null {
    const file = (n: string) => n.split("/").pop();
    if (image.libs.length !== here.libs.length) return `${here.libs.length} libraries, ${image.libs.length} in the image`;
    for (const [i, [name, memory, table]] of image.libs.entries()) {
        const [n, mem, tab] = here.libs[i];
        if (n !== name) return `library ${i} is ${file(n)}, ${file(name)} in the image`;
        if (mem !== memory || tab !== table) return `${file(name)} is at another address`;
    }
    for (const k of ["table", "refs", "interned"] as const) if (image[k] !== here[k]) return `${k}: ${here[k]}, ${image[k]} in the image`;
    if (image.handed.length !== here.handed.length || image.handed.some((a, i) => a !== here.handed[i])) return "an object of the boot is at another address";
    return null;
}

/**
 * Whether the libraries loaded now are not those of the boot. Where a later one landed depends on what the cells had
 * allocated, which a fresh worker cannot repeat. Another handle on a library of the boot is not a load. Read from the
 * linker's own list and never from anything Python says, which an approved cell can rewrite.
 */
export function loadedLate(m: ImageModule, boot: BootState): boolean {
    const now = librariesNow(m);
    return now.size !== boot.libs.size || [...now].some((d) => !boot.libs.has(d));
}

/** How one JS reference is written down. */
function describeRef(v: unknown, names: ReadonlyMap<string, unknown>): RefState {
    if (v === undefined) return { odd: "undefined" };
    if (typeof v === "number" && (!Number.isFinite(v) || Object.is(v, -0))) return { odd: Object.is(v, -0) ? "-0" : String(v) as "NaN" };
    if (v === null || typeof v === "string" || typeof v === "number" || typeof v === "boolean") return { value: v };
    if (typeof v === "bigint") return { big: String(v) };
    for (const [name, o] of names) if (o === v) return { name };
    return { lost: typeof v };   // never its class or text: reading either can run a cell's code
}

/** The value a description stands for. A name that is not among the boot's is a lost one. */
function rebindRef(r: Exclude<RefState, "boot">, names: ReadonlyMap<string, unknown>): unknown {
    if ("value" in r) return r.value;
    if ("odd" in r) return r.odd === "undefined" ? undefined : Number(r.odd);
    if ("big" in r) return BigInt(r.big);
    if ("name" in r && names.has(r.name)) return names.get(r.name);
    return lostRef();
}

/** A JS object that is no longer there: any use throws an ordinary error, which Python sees as a `JsException`. */
export function lostRef(): unknown {
    const fail = (): never => { throw new Error("this JavaScript object was not restored with the Python names"); };
    // The three Pyodide reads of any object it meets, before a cell uses it.
    const probed = new Set<PropertyKey>([Symbol.toPrimitive, Symbol.toStringTag, "then"]);
    return new Proxy(function () {}, { get: (_t, p) => (probed.has(p) ? undefined : fail()), set: fail, has: fail, apply: fail, construct: fail, ownKeys: fail, deleteProperty: fail, defineProperty: fail });
}

/**
 * Describe what this worker's memory needs beside it. Reads only, and runs no Python.
 * @returns null when a function-table slot holds a function no library exports, or one of the boot's was written since:
 *   nothing could put it back
 */
export function describeImage(m: ImageModule, boot: BootState): ImageState | null {
    if (boot.rewritten()) return null;
    const exported = new Map<unknown, [string, string]>();
    for (const [lib, d] of Object.entries(m.LDSO.loadedLibsByName)) for (const [symbol, f] of Object.entries(d.exports ?? {})) if (typeof f === "function" && !exported.has(f)) exported.set(f, [lib, symbol]);
    const table: ImageState["table"] = [];
    for (let i = boot.layout.table; i < m.wasmTable.length; i++) {
        const f = m.wasmTable.get(i), from = f ? exported.get(f) : null;
        if (from === undefined) return null;
        table.push(from);
    }
    return {
        layout: boot.layout, heap: m.HEAP8.length, table,
        handles: Object.entries(m.LDSO.loadedLibsByHandle).filter(([h]) => !boot.handles.has(h)).map(([h, d]) => [Number(h), d.name]),
        refs: refsNow(m).map((v, i) => (i < boot.refs.length && Object.is(v, boot.refs[i]) ? "boot" : describeRef(v, boot.names))),
        interned: internedNow(m).slice(boot.layout.interned).map(String),
        fds: openFds(m),
    };
}

const CHUNK = 4 << 20;

/**
 * The memory as gzip, read in place a chunk at a time, so no second copy of it is made. Nothing may run in the
 * interpreter until this settles.
 * @param limit the most compressed bytes worth having
 * @param stopped asked between chunks: true gives the save up
 * @returns the compressed parts, or why there are none
 */
export async function packMemory(m: ImageModule, limit: number, stopped: () => boolean): Promise<Uint8Array<ArrayBuffer>[] | "size" | "stopped"> {
    const gzip = new Gzip("gzip"), w = gzip.writable.getWriter(), r = gzip.readable.getReader();
    const memory = new Uint8Array(m.HEAP8.buffer as ArrayBuffer, m.HEAP8.byteOffset, m.HEAP8.length);
    const parts: Uint8Array<ArrayBuffer>[] = [];
    let size = 0, over: "size" | "stopped" | null = null;
    const write = (async () => {
        for (let at = 0; at < memory.length && !over; at += CHUNK) { if (stopped()) { over = "stopped"; break; } await w.write(memory.subarray(at, at + CHUNK)); }
        await w.close();
    })();
    const read = (async () => {
        for (;;) {
            const { done, value } = await r.read();
            if (done) return;
            size += value.length;
            if (size > limit) over ??= "size";
            if (over) parts.length = 0; else parts.push(value as Uint8Array<ArrayBuffer>);
        }
    })();
    await Promise.all([write, read]);
    return over ?? parts;
}

/**
 * Why this worker cannot become the image, or null. Changes nothing. The libraries' exports are looked up here, so the
 * restore that follows has every function it will need before it writes a byte.
 */
export function cannotRestore(m: ImageModule, boot: BootState, image: ImageState): string | null {
    const diff = layoutDiff(image.layout, boot.layout);
    if (diff) return diff;
    // A cell is the caller's to rule out: this sees one only by what it left Python holding.
    const now = refsNow(m);
    if (m.wasmTable.length !== boot.layout.table || now.length !== boot.refs.length || now.some((v, i) => !Object.is(v, boot.refs[i]))) return "this worker has already run something";
    if (image.heap < m.HEAP8.length) return "the image's memory is smaller than a fresh start's";
    if (image.refs.length < boot.refs.length) return "the image holds fewer JavaScript references than a fresh start";
    for (const slot of image.table) if (slot && typeof m.LDSO.loadedLibsByName[slot[0]]?.exports?.[slot[1]] !== "function") return "a function of the image is in no library here";
    if (image.handles.some(([, lib]) => !m.LDSO.loadedLibsByName[lib])) return "a library the image had open is not loaded here";
    return null;
}

/**
 * Become the image. Only after {@link cannotRestore} gave null, and nothing may run in the interpreter until this
 * settles. A throw leaves the memory half written: the worker must be ended, never used.
 * @param packed the image as {@link packMemory} made it: the very buffer whose tag was checked
 */
export async function restoreImage(m: ImageModule, boot: BootState, image: ImageState, packed: Uint8Array<ArrayBuffer>): Promise<void> {
    // JS counts the interned strings in the memory about to be replaced: added first, both agree afterwards.
    for (const s of image.interned) m.__hiwire_immortal_add(s);
    reserveFds(m, image.fds);
    if (image.heap > m.HEAP8.length) m.growMemory(image.heap);
    let at = 0;
    const gunzip = new Gunzip("gzip"), w = gunzip.writable.getWriter(), r = gunzip.readable.getReader();
    const feed = (async () => {
        for (let i = 0; i < packed.length; i += CHUNK) await w.write(packed.subarray(i, i + CHUNK));
        await w.close();
    })();
    const write = (async () => {
        for (;;) {
            const { done, value } = await r.read();
            if (done) return;
            if (at + value.length > image.heap) { void r.cancel().catch(() => {}); throw new Error("the image is longer than its record says"); }
            new Uint8Array(m.HEAP8.buffer, m.HEAP8.byteOffset).set(value, at);
            at += value.length;
        }
    })();
    await Promise.all([feed, write]);
    if (at !== image.heap) throw new Error("the image is shorter than its record says");
    m.HEAP8.fill(0, at);   // growth is by whole steps: what is past the image must read as never used
    const first = image.layout.table, t = m.wasmTable;
    if (image.table.length) t.grow(first + image.table.length - t.length);
    image.table.forEach((slot, i) => t.set(first + i, slot ? m.LDSO.loadedLibsByName[slot[0]].exports![slot[1]] : null));
    for (const [h, lib] of image.handles) m.LDSO.loadedLibsByHandle[h] = m.LDSO.loadedLibsByName[lib];
    image.refs.forEach((ref, i) => { if (ref !== "boot") m.__hiwire_set(i, rebindRef(ref, boot.names)); });
}

/** Take each descriptor the image had open and this worker has not with a stream that answers EBADF, so a file object from before never reaches a file opened after. */
function reserveFds(m: ImageModule, fds: readonly number[]): void {
    const { FS } = m, bad = (): never => { throw new FS.ErrnoError(8); };   // 8: EBADF
    const stream_ops = { read: bad, write: bad, llseek: bad, mmap: bad, msync: bad, ioctl: bad };
    const { node } = FS.lookupPath("/dev/null");
    for (const fd of fds) if (!FS.streams[fd]) FS.createStream({ node, path: "/dev/null", flags: 0, seekable: true, position: 0, stream_ops, ungotten: [], error: false }, fd);
}
