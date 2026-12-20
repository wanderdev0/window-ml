// page-descriptor.ts — the hash of what a page-offered tool says about itself, the one fact a `page` policy can pin a tool by.

import { RUN_PAYLOAD_LIMITS } from "./run-payload-check";

/** The form tag the hashed bytes begin with: a change to how the descriptor is written bumps it, so an old hash never equals a new one. */
const FORM_TAG = "window-ml/page-descriptor/1\n";

/** The longest canonical form hashed, in characters: a description at its byte limit with every byte escaped to six characters, a
 *  schema at its limit, and the braces and keys around them (`RUN_PAYLOAD_LIMITS`), so no tool a run may hold is left without facts by size alone. */
export const PAGE_DESCRIPTOR_MAX_CHARS = 6 * RUN_PAYLOAD_LIMITS.toolDescriptionBytes + 2 + RUN_PAYLOAD_LIMITS.toolSchemaBytes + 64;

/** How deep a value may nest before it is read as a cycle or a bomb: the depth a payload may carry (`RUN_PAYLOAD_LIMITS`). */
const MAX_DEPTH = RUN_PAYLOAD_LIMITS.depth;

/** Whether an object is plain data by its shape alone: a prototype of `Object.prototype` or null, no symbol keys, and the
 *  `[object Object]` tag (so not an arguments object, an Error or a boxed primitive). Arrays are not plain objects. */
function isPlainShape(o: object): boolean {
    if (Array.isArray(o)) return false;
    const proto = Object.getPrototypeOf(o);
    return (proto === Object.prototype || proto === null) && Object.getOwnPropertySymbols(o).length === 0 && Object.prototype.toString.call(o) === "[object Object]";
}

/** Thrown by {@link writeCanon} for anything that is not plain JSON data; never leaves this module. */
class NotData extends Error {}

/**
 * Write a value as canonical JSON: keys sorted by UTF-16 code unit at every depth, array order kept, strings and finite
 * numbers as `JSON.stringify` writes them. Reads the value as it stands: own enumerable string keys, data properties
 * only, so no getter and no `toJSON` runs. Throws {@link NotData} for NaN, an infinity, `undefined`, a hole, a function, a
 * symbol, a bigint, a cycle, a symbol-keyed or accessor property, and any object whose prototype is not `Object.prototype`
 * or null (a Date, a Map, a typed array, a class instance).
 */
function writeCanon(v: unknown, out: string[], budget: { left: number }, seen: Set<object>): void {
    const put = (s: string): void => { budget.left -= s.length; if (budget.left < 0) throw new NotData("too long"); out.push(s); };
    if (v === null) return put("null");
    switch (typeof v) {
        case "string": return put(JSON.stringify(v));
        case "boolean": return put(v ? "true" : "false");
        case "number": if (!Number.isFinite(v)) throw new NotData("not finite"); return put(JSON.stringify(v));
        case "object": break;
        default: throw new NotData(typeof v);
    }
    const o = v as object;
    if (seen.has(o) || seen.size >= MAX_DEPTH) throw new NotData("cycle or too deep");
    seen.add(o);
    const proto = Object.getPrototypeOf(o);
    if (Array.isArray(o)) {
        if (proto !== Array.prototype || Object.getOwnPropertySymbols(o).length) throw new NotData("not a plain array");
        const names = Object.getOwnPropertyNames(o);
        if (names.length !== o.length + 1) throw new NotData("a hole or an extra property");
        put("[");
        for (let i = 0; i < o.length; i++) {
            const d = Object.getOwnPropertyDescriptor(o, String(i));
            if (!d || !("value" in d)) throw new NotData("a hole or an accessor");
            if (i) put(",");
            writeCanon(d.value, out, budget, seen);
        }
        put("]");
    } else {
        if (!isPlainShape(o)) throw new NotData("not plain data");
        put("{");
        let first = true;
        for (const k of Object.keys(o).sort()) {
            const d = Object.getOwnPropertyDescriptor(o, k);
            if (!d || !("value" in d)) throw new NotData("an accessor");
            if (!first) put(",");
            first = false;
            put(JSON.stringify(k) + ":");
            writeCanon(d.value, out, budget, seen);
        }
        put("}");
    }
    seen.delete(o);
}

/**
 * Whether the tool, which has passed {@link isPlainShape} and whose `description` and `parameters` have been written as canonical
 * JSON, is no Proxy. `structuredClone` refuses a Proxy before any trap runs, but runs getters and walks every value, so it is
 * asked only when nothing in the tool can run code: every own property a data property holding a primitive, or the `description`
 * or `parameters` already walked. A tool with an accessor or a function or object elsewhere is not asked (it is a plain-shaped
 * object whose extra fields are outside the hash); a Proxy with traps has had them run by the reads above, which no order avoids.
 */
function notProxy(tool: object): boolean {
    // A backstop, not the boundary: this relies on the caller passing structured-cloned values. A page's offer is copied to plain
    // data by `ml.offerTools`, its nested values refuse a Proxy at the page's own clone, and the worker reads the held set back
    // across a message (docs/spec/FUNCTION_SURFACE.md; tests/page-offer-proxy.test.mjs).
    if (typeof structuredClone !== "function") return true;
    for (const [k, d] of Object.entries(Object.getOwnPropertyDescriptors(tool))) {
        if (!("value" in d)) return true;
        if (k === "description" || k === "parameters") continue;
        if ((typeof d.value === "object" && d.value !== null) || typeof d.value === "function" || typeof d.value === "symbol") return true;
    }
    try { structuredClone(tool); return true; } catch { return false; }
}

/**
 * The hash of what a page-offered tool describes itself as: SHA-256, in hex, over {@link FORM_TAG} and the canonical JSON of
 * `{description, parameters}`. Pass the tool entry exactly as the run holds it (`pageTools.tools[i]`): the hash is over the
 * same parsed `description` and `parameters` the worker later shows the person and sends to the model, never a second
 * read of what the page sent. A field the entry does not have is left out; one it has as `undefined` is no facts.
 * @param tool the entry
 * @returns the hash, or null when the tool is not a plain object (a Date, a Map, an array, a class instance, a Proxy, an object that only inherits its fields), when its fields are not plain data, or when it is past {@link PAGE_DESCRIPTOR_MAX_CHARS} (the call then asks)
 */
export async function pageToolDescriptor(tool: unknown): Promise<string | null> {
    try {
        if (typeof tool !== "object" || tool === null || !isPlainShape(tool)) return null;
        const fields: Record<string, unknown> = Object.create(null);
        for (const k of ["description", "parameters"]) {
            const d = Object.getOwnPropertyDescriptor(tool, k);
            if (!d) continue;
            if (!("value" in d)) return null;
            fields[k] = d.value;
        }
        const out: string[] = [];
        writeCanon(fields, out, { left: PAGE_DESCRIPTOR_MAX_CHARS }, new Set());
        if (!notProxy(tool)) return null;
        const bytes = new TextEncoder().encode(FORM_TAG + out.join(""));
        const digest = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
        return Array.from(digest, (b) => b.toString(16).padStart(2, "0")).join("");
    } catch { return null; }
}
