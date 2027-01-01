// ml-vars.ts — `ml.vars` as JavaScript calls it (docs/spec/ONE_EXECUTOR.md, section 4): a value copied to plain data before it leaves, and the four calls over whatever channel the code has.

// Pure, and bundled into an isolated exec's world (isolated-kit.ts), so it imports nothing of the worker's. A value
// crosses in the ml wire's form (docs/spec/ML_WIRE.md, "What crosses"): bytes as `{ $bytes: base64 }`, and a plain object
// that looks like a tag wrapped one level, so the two stay apart. What cannot be kept is refused by name: nothing a
// script set comes back as something else.

import { fromB64, toB64 } from "./plain-b64";
import { isTable } from "../table/table-brand";
import type { TableLike } from "../table/table-data";

/** The members, by name. */
export const VARS_CALLS = ["get", "set", "keys", "delete"] as const;
/** One of the members. */
export type VarsCallName = typeof VARS_CALLS[number];
/** The {@link VARS_CALLS} that change a name; the others only read. */
export const VARS_CHANGES: readonly VarsCallName[] = ["set", "delete"];

/** The most bytes one JSON value may be, as UTF-8 JSON. */
export const VAR_JSON_BYTES = 8 * 1024 * 1024;
/** The most bytes one bytes value may be: what one read can answer, since the wire's cap counts them as base64. */
export const VAR_BYTES = 768 * 1024;
/** How deep a value may nest. */
export const VAR_DEPTH = 64;
const PATH_CHARS = 80;
/** How many characters are copied between two reports to a metered caller. */
const SPEND_CHARS = 4096;

/** A value that cannot be kept, by what it is and where. */
const refused = (what: string, path: string): TypeError =>
    new TypeError(`ml.vars.set: the value${path ? ` has ${what} at ${path.length > PATH_CHARS ? `${path.slice(0, PATH_CHARS)}…` : path}, which` : ` is ${what}, which`} cannot be kept. Use strings, finite numbers, booleans, null, arrays and plain objects, or bytes alone. Nothing was set.`);

const define = (o: Record<string, unknown>, k: string, value: unknown): void => { Object.defineProperty(o, k, { value, enumerable: true, writable: true, configurable: true }); };

/** The kind of an object by its shape, in any realm: a tag is read, never `instanceof`. */
const tagOf = (v: object): string => Object.prototype.toString.call(v).slice(8, -1);

/** A String object's text (what `ml.dereference` answers), read from its own slot, or null for any other object. */
const textOf = (v: object): string | null => { try { return String.prototype.valueOf.call(v); } catch { return null; } };

/**
 * Copy a script's value to wire form. No getter and no `toJSON` of it runs, a hole or `undefined` is refused rather than
 * turned into null, and the walk stops once the text is past {@link VAR_JSON_BYTES}.
 * A String object is kept as its text, as JSON does.
 * @param value the value
 * @param spend told of the characters copied, in portions, as they are: a metered caller throws from it to stop the copy
 * @returns the copy: bytes as their tag, anything else JSON data
 * @throws TypeError naming what cannot be kept, or RangeError for a value past its limit
 */
export function varToWire(value: unknown, spend?: (chars: number) => void): unknown {
    if (value && typeof value === "object") {
        const tag = tagOf(value);
        if (tag === "Uint8Array" || tag === "ArrayBuffer") {
            const size = (value as Uint8Array | ArrayBuffer).byteLength;
            if (size > VAR_BYTES) throw new RangeError(`ml.vars.set: the value is ${size.toLocaleString("en-US")} bytes, past the ${VAR_BYTES.toLocaleString("en-US")} one such value may have. Nothing was set. Larger bytes go in a file under /files/agent.`);
            spend?.(size);
            return { $bytes: toB64(tag === "ArrayBuffer" ? new Uint8Array(value as ArrayBuffer) : value as Uint8Array) };
        }
    }
    let chars = 0, told = 0;
    const onPath = new Set<object>();
    const copy = (v: unknown, path: string, depth: number): unknown => {
        chars += typeof v === "string" ? v.length + 2 : 1;
        if (chars > VAR_JSON_BYTES) throw new RangeError(`ml.vars.set: the value is past the ${VAR_JSON_BYTES.toLocaleString("en-US")} bytes of JSON one such value may have. Nothing was set.`);
        if (chars - told >= SPEND_CHARS) { spend?.(chars - told); told = chars; }
        if (v === null || typeof v === "string" || typeof v === "boolean") return v;
        if (typeof v === "number") { if (Number.isFinite(v)) return v; throw refused(String(v), path); }
        if (typeof v !== "object") throw refused(v === undefined ? "undefined" : `a ${typeof v}`, path);
        const text = textOf(v);
        if (text !== null) return copy(text, path, depth);
        if (onPath.has(v)) throw refused("a cycle", path);
        if (depth >= VAR_DEPTH) throw refused(`more than ${VAR_DEPTH} levels`, path);
        onPath.add(v);
        if (isTable(v)) throw new TypeError(`ml.vars.set: the value${path ? ` has a table at ${path.slice(0, 80)}` : " is a table"}, which JavaScript cannot set yet. ml.vars.set(name, await t.records()) keeps a list of rows instead, and Python then reads a list, not a DataFrame. Nothing was set.`);
        const own = (k: string | number, at: string): unknown => {
            const d = Object.getOwnPropertyDescriptor(v, k);
            if (!d) throw refused("a hole", at);
            if (!("value" in d)) throw refused("a getter", at);
            return copy(d.value, at, depth + 1);
        };
        let out: unknown;
        if (Array.isArray(v)) {
            const list: unknown[] = [];
            for (let i = 0; i < v.length; i++) list.push(own(i, `${path}[${i}]`));
            out = list;
        } else {
            const proto = Object.getPrototypeOf(v), tag = tagOf(v);
            if (proto !== null && (Object.getPrototypeOf(proto) !== null || tag !== "Object")) throw refused(`a ${tag === "Object" ? "class instance" : tag.slice(0, 40)}`, path);
            const o: Record<string, unknown> = {}, keys = Object.keys(v);
            for (const k of keys) { chars += k.length + 3; define(o, k, own(k, `${path}.${k}`)); }
            out = keys.length === 1 && keys[0].startsWith("$") ? { $: o } : o;
        }
        onPath.delete(v);
        return out;
    };
    const out = copy(value, "", 0);
    spend?.(chars - told);
    return out;
}

/**
 * The value an answer in wire form stands for: a `$bytes` tag as a `Uint8Array`, a wrapped object as the object it is.
 * @param v the answer
 */
export function varFromWire(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(varFromWire);
    if (!v || typeof v !== "object") return v;
    const o = v as Record<string, unknown>, keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "$bytes" && typeof o.$bytes === "string") return fromB64(o.$bytes);
    const from = keys.length === 1 && keys[0] === "$" && o.$ && typeof o.$ === "object" ? o.$ as Record<string, unknown> : o;
    const out: Record<string, unknown> = {};
    for (const k of Object.keys(from)) define(out, k, varFromWire(from[k]));
    return out;
}

/** `ml.vars` as a script has it. */
export interface MlVars {
    get(name: string, opts?: { pipe?: string | string[] }): Promise<unknown>;
    set(name: string, value: unknown): Promise<void>;
    keys(): Promise<string[]>;
    delete(name: string): Promise<void>;
}

/**
 * The members over a channel, each call one request.
 * @param ask sends a call with its arguments in wire form, and answers in wire form or rejects
 * @param table makes the table a script gets of a stored one's first rows and its row's key
 */
export function mlVars(ask: (call: VarsCallName, args: unknown[]) => Promise<unknown>, table?: (t: { key: string; like: TableLike }) => unknown): Readonly<MlVars> {
    return Object.freeze({
        async get(name: string, opts?: { pipe?: string | string[] }) {
            const got = await ask("get", opts?.pipe == null ? [name] : [name, { pipe: opts.pipe }]);
            // The worker's own tag: data shaped like one crosses wrapped.
            const t = got && typeof got === "object" && Object.keys(got).length === 1 ? (got as { $table?: { key: string; like: TableLike } }).$table : undefined;
            return t && table ? table(t) : varFromWire(got);
        },
        async set(name: string, value: unknown) { await ask("set", [name, varToWire(value)]); },
        async keys() { return await ask("keys", []) as string[]; },
        async delete(name: string) { await ask("delete", [name]); },
    });
}
