// name-copy.ts — a kept name's value as plain data: taken where a script ran, checked by the worker, rebuilt for a later one.

// docs/spec/ONE_EXECUTOR.md section 9, "The copies". A flat table of nodes, so a deep, shared or cyclic value has a form
// and nothing here recurses. The isolated world gets `takeCopy` and `buildCopy` in its kit (isolated-kit.ts). A copy taken
// in the page's heap is the page's word: `checkCopy` rebuilds it field by field before the worker keeps it.

/** A value inside a copy: a primitive as itself, or a tagged one: undefined, a hole, a number JSON has no word for, a
 *  bigint, or a node of the table by its index. */
export type CopyPart = string | number | boolean | null | ["u"] | ["h"] | ["n", string] | ["b", string] | ["r", number];

/** One container of a copy: array (with its extra fields), object (`z`: no prototype), Date, Map, Set, or bytes. */
export type CopyNode =
    | { t: "a"; i: CopyPart[]; x?: [string, CopyPart][] }
    | { t: "o"; e: [string, CopyPart][]; z?: 1 }
    | { t: "d"; i: number | null }
    | { t: "m"; e: [CopyPart, CopyPart][] }
    | { t: "s"; i: CopyPart[] }
    | { t: "b"; k: string; i: string };

/** A value as data. */
export interface NameCopy { v: 1; r: CopyPart; n: CopyNode[] }

/** Why a value has no copy: it holds something that is no plain data (a function, a node, a class instance, an
 *  accessor, a Proxy), or it is over the bound. */
export type NoCopy = "kind" | "large";

/** The largest copy of one name, in bytes of its JSON (provisional). */
export const COPY_MAX = 256 * 1024;
/** The most a run's copies hold together (provisional). */
export const COPY_RUN_MAX = 1024 * 1024;
/** The most every run's copies hold together: session storage's 10 MB also holds the task tables and the logs (provisional). */
export const COPY_ALL_MAX = 4 * 1024 * 1024;

/**
 * A value as a copy, or why it has none. Reads own data properties by their descriptors, so no getter runs; anything it
 * cannot carry whole makes the value have no copy, never a part of one.
 * @param value the value
 * @param max stop past about this many characters
 */
export function takeCopy(value: unknown, max: number): { copy: NameCopy; chars: number } | { why: NoCopy; chars: number } {
    const nodes: any[] = [], from: any[] = [], seen = new Map<object, number>();
    let chars = 0;
    const no = (why: string): never => { throw { why }; };
    const spend = (n: number): void => { if ((chars += n) > max) no("large"); };
    const typed = Object.getPrototypeOf(Uint8Array.prototype);
    const kindOfBytes = Object.getOwnPropertyDescriptor(typed, Symbol.toStringTag)!.get!;
    const part = (x: any): any => {
        if (typeof x === "string") { spend(x.length + 3); return x; }
        spend(8);
        if (x === null || typeof x === "boolean") return x;
        if (x === undefined) return ["u"];
        if (typeof x === "number") return Number.isFinite(x) && !Object.is(x, -0) ? x : ["n", Object.is(x, -0) ? "-0" : String(x)];
        if (typeof x === "bigint") { const s = String(x); spend(s.length); return ["b", s]; }
        if (typeof x !== "object") return no("kind");
        let at = seen.get(x);
        if (at === undefined) { at = from.length; seen.set(x, at); from.push(x); }
        return ["r", at];
    };
    const field = (o: object, k: PropertyKey): any => {
        const d = Object.getOwnPropertyDescriptor(o, k);
        return d && "value" in d && d.enumerable ? d.value : no("kind");
    };
    /** No own properties of its own: a Date, a Map or bytes with a field added is no plain data. */
    const bare = (o: object): void => { if (Reflect.ownKeys(o).length) no("kind"); };
    const node = (o: any): any => {
        const proto = Object.getPrototypeOf(o);
        if (Array.isArray(o)) {
            if (proto !== Array.prototype) no("kind");
            const n = o.length, i: any[] = [], x: any[] = [];
            spend(n * 2);   // before the loop: a hole is counted too, so `a[1e9] = 1` ends here
            for (let k = 0; k < n; k++) i.push(Object.prototype.hasOwnProperty.call(o, k) ? part(field(o, k)) : ["h"]);
            const keys = Reflect.ownKeys(o);
            // The indexes come first, in order, then `length`, then what else was put on it (a match's `index`).
            for (const k of keys) {
                if (k === "length" || (typeof k === "string" && String(Number(k) >>> 0) === k && Number(k) < n)) continue;
                if (typeof k !== "string") no("kind");
                spend((k as string).length + 6);
                x.push([k, part(field(o, k))]);
            }
            return x.length ? { t: "a", i, x } : { t: "a", i };
        }
        if (proto === Object.prototype || proto === null) {
            const e: any[] = [];
            for (const k of Reflect.ownKeys(o)) {
                if (typeof k !== "string") no("kind");
                spend((k as string).length + 6);
                e.push([k, part(field(o, k))]);
            }
            return proto === null ? { t: "o", e, z: 1 } : { t: "o", e };
        }
        if (proto === Date.prototype) { bare(o); const ms = Date.prototype.getTime.call(o); return { t: "d", i: Number.isFinite(ms) ? ms : null }; }
        if (proto === Map.prototype) {
            bare(o);
            const e: any[] = [];
            Map.prototype.forEach.call(o, (v: unknown, k: unknown) => { e.push([part(k), part(v)]); });
            return { t: "m", e };
        }
        if (proto === Set.prototype) {
            bare(o);
            const i: any[] = [];
            Set.prototype.forEach.call(o, (v: unknown) => { i.push(part(v)); });
            return { t: "s", i };
        }
        const isBuffer = proto === ArrayBuffer.prototype, name = isBuffer ? "ArrayBuffer" : kindOfBytes.call(o);
        if (!name || (!isBuffer && proto !== (globalThis as any)[name]?.prototype)) no("kind");
        // Sized before anything lists it: a typed array's own keys are its elements.
        const length = Object.getOwnPropertyDescriptor(isBuffer ? ArrayBuffer.prototype : typed, "byteLength")!.get!.call(o) as number;
        spend(Math.ceil(length / 3) * 4 + 16);
        if (isBuffer) bare(o);
        else for (const k of Reflect.ownKeys(o)) if (typeof k !== "string" || String(Number(k) >>> 0) !== k) no("kind");
        const bytes = isBuffer ? new Uint8Array(o) : new Uint8Array(o.buffer, o.byteOffset, length);
        let s = "";
        for (let k = 0; k < bytes.length; k++) s += String.fromCharCode(bytes[k]);
        return { t: "b", k: name, i: btoa(s) };
    };
    try {
        const r = part(value);
        for (let k = 0; k < from.length; k++) nodes.push(node(from[k]));
        // A Proxy over plain data looks like it from here; the clone refuses one. Asked last: all it walks is plain data by
        // now, so it runs no getter. (A trap did run above, inside the script's own call: no read tells a Proxy apart.)
        // The clone recurses: a value nested thousands deep overflows it and has no copy either.
        if (typeof structuredClone === "function") structuredClone(value);
        return { copy: { v: 1, r, n: nodes }, chars };
    } catch (e) {
        // A Proxy's trap may throw anything at all: the value has no copy.
        let why: unknown;
        try { why = (e as { why?: unknown } | null)?.why; } catch { /* a thrown thing that throws when read */ }
        return { why: why === "large" ? "large" : "kind", chars };
    }
}

/**
 * The value a checked copy stands for, new at every call.
 * @param c the copy
 * @param made told of each container built, for a reader that marks them its own
 */
export function buildCopy(c: NameCopy, made?: (o: object) => void): unknown {
    const bytesOf = (k: string, b64: string): object => {
        const s = atob(b64), bytes = new Uint8Array(s.length);
        for (let i = 0; i < s.length; i++) bytes[i] = s.charCodeAt(i);
        return k === "ArrayBuffer" ? bytes.buffer : new (globalThis as any)[k](bytes.buffer);
    };
    const objects = c.n.map((n): any => {
        const o = n.t === "a" ? [] : n.t === "o" ? (n.z ? Object.create(null) : {}) : n.t === "d" ? new Date(n.i === null ? NaN : n.i)
            : n.t === "m" ? new Map() : n.t === "s" ? new Set() : bytesOf(n.k, n.i);
        made?.(o);
        return o;
    });
    const value = (p: CopyPart): unknown => {
        if (!Array.isArray(p)) return p;
        return p[0] === "r" ? objects[p[1]] : p[0] === "n" ? Number(p[1]) : p[0] === "b" ? BigInt(p[1]) : undefined;
    };
    // Defined, not assigned: `__proto__` is a key like another.
    const put = (o: object, k: PropertyKey, p: CopyPart): void => { Object.defineProperty(o, k, { value: value(p), writable: true, enumerable: true, configurable: true }); };
    c.n.forEach((n, at) => {
        const o = objects[at];
        if (n.t === "a") {
            o.length = n.i.length;
            n.i.forEach((p, i) => { if (!(Array.isArray(p) && p[0] === "h")) put(o, i, p); });
            for (const [k, p] of n.x ?? []) put(o, k, p);
        } else if (n.t === "o") for (const [k, p] of n.e) put(o, k, p);
        else if (n.t === "m") for (const [k, v] of n.e) o.set(value(k), value(v));
        else if (n.t === "s") for (const p of n.i) o.add(value(p));
    });
    return value(c.r);
}

/** What `buildCopy` may construct from bytes, with the width a length has to divide by. */
const BYTES: Readonly<Record<string, number>> = {
    ArrayBuffer: 1, Int8Array: 1, Uint8Array: 1, Uint8ClampedArray: 1, Int16Array: 2, Uint16Array: 2, Int32Array: 4,
    Uint32Array: 4, Float32Array: 4, Float64Array: 8, BigInt64Array: 8, BigUint64Array: 8,
};

/** The bytes a copy takes in storage. */
export const copyBytes = (c: NameCopy): number => new TextEncoder().encode(JSON.stringify(c)).length;

/**
 * A copy as it came from a script's world, rebuilt with only what a copy may hold, or null. It may be the page's word:
 * every field is checked, so `buildCopy` cannot be made to construct anything else, and its size is measured here.
 * @param raw what arrived
 * @param text what each string and key becomes (the secrets' fakes)
 */
export function checkCopy(raw: unknown, text: (s: string) => string = (s) => s): NameCopy | null {
    const c = raw as { v?: unknown; r?: unknown; n?: unknown } | null;
    if (!c || typeof c !== "object" || c.v !== 1 || !Array.isArray(c.n)) return null;
    const count = c.n.length;
    const bad = (): never => { throw new Error("not a copy"); };
    const part = (p: unknown, hole = false): CopyPart => {
        if (typeof p === "string") return text(p);
        if (p === null || typeof p === "boolean" || (typeof p === "number" && Number.isFinite(p))) return p;
        if (!Array.isArray(p)) return bad();
        const [tag, x] = p as unknown[];
        if (tag === "u") return ["u"];
        if (tag === "h" && hole) return ["h"];
        if (tag === "n" && (x === "NaN" || x === "Infinity" || x === "-Infinity" || x === "-0")) return ["n", x];
        if (tag === "b" && typeof x === "string" && /^-?\d+$/.test(x)) return ["b", x];
        if (tag === "r" && typeof x === "number" && Number.isInteger(x) && x >= 0 && x < count) return ["r", x];
        return bad();
    };
    const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : bad());
    const key = (k: unknown): string => (typeof k === "string" ? text(k) : bad());
    const fields = (v: unknown): [string, CopyPart][] => list(v).map((f) => { const [k, p] = list(f); return [key(k), part(p)]; });
    try {
        const n = c.n.map((raw): CopyNode => {
            const o = raw as Record<string, unknown> | null;
            switch (o?.t) {
                case "a": {
                    const i = list(o.i).map((p) => part(p, true));
                    // An index or `length` belongs in `i`: as an extra field it could make the array any size.
                    const x = o.x === undefined ? [] : fields(o.x);
                    if (x.some(([k]) => k === "length" || /^\d+$/.test(k))) bad();
                    return x.length ? { t: "a", i, x } : { t: "a", i };
                }
                case "o": return o.z ? { t: "o", e: fields(o.e), z: 1 } : { t: "o", e: fields(o.e) };
                case "d": return { t: "d", i: o.i === null || (typeof o.i === "number" && Number.isFinite(o.i)) ? o.i as number | null : bad() };
                case "m": return { t: "m", e: list(o.e).map((f) => { const [k, v] = list(f); return [part(k), part(v)]; }) };
                case "s": return { t: "s", i: list(o.i).map((p) => part(p)) };
                case "b": {
                    const width = typeof o.k === "string" && Object.hasOwn(BYTES, o.k) ? BYTES[o.k] : bad();
                    if (typeof o.i !== "string" || atob(o.i).length % width) bad();
                    return { t: "b", k: o.k as string, i: o.i as string };
                }
                default: return bad();
            }
        });
        return { v: 1, r: part(c.r), n };
    } catch { return null; }
}
