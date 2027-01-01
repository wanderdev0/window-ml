// js-facade.ts — the script's `ml` in the JS sandbox: the Python facade's shape (ml-facade.ts) written in JavaScript, run
// inside the realm before the script (docs/spec/JS_SANDBOX.md, "Its `ml`").

// The facade is JavaScript source evaluated in the cell's realm as a function `(send) => [ml, MlError, MlPointer]`, called
// once with the host's transport and then forgotten: `send(requestJson)` returns a promise of the FINAL answer as JSON
// text. Nothing on the global object reaches `send`; only a member call does. The request is `{ seq, call, args }` only:
// which client and run it is for is stamped outside, by the offscreen document. `JSON` is captured before the script
// runs, so a script that replaces `JSON` breaks only its own reads.
// - A member is any public property: `await ml.config()`, `await ml.sh.run("ls")`. Which members exist is the SERVER's
//   list; an absent one is an `MlError` the script can catch.
// - A trailing plain object is the call's options, as the wire's convention is.
// - Data shaped like a tag (one key starting with "$") crosses wrapped as `{"$": …}` both ways, unwrapped one level.
// - An answer decodes to: a `value` as plain data (`{"$bytes": …}` as a `Uint8Array`, `{"$secret": …}` as an opaque
//   frozen handle); a `pointer` as an `MlPointer` naming its token; an `error` as a thrown `MlError` with its `code`.
// - `ml.table` answers its rows as plain data. A table whose answer is bytes (a stored table, a /files/ file: Arrow or
//   Parquet the Python sandbox reads into a DataFrame) is refused here, `Absent`: this sandbox has no reader for them.

import { VAR_BYTES, VAR_DEPTH, VAR_JSON_BYTES } from "../ml/ml-vars";

/** The names the facade puts on the realm's global object. */
export const JS_FACADE_NAMES = ["ml", "MlError", "MlPointer"] as const;

/** The facade's source: one function expression `(send) => [ml, MlError, MlPointer]`. */
export const JS_FACADE_SOURCE = String.raw`(function (send) {
    "use strict";
    const parse = JSON.parse, stringify = JSON.stringify, note = console.log, freeze = Object.freeze, keys = Object.keys, isArray = Array.isArray;
    const B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    const b64e = (u8) => {
        let s = "";
        for (let i = 0; i < u8.length; i += 3) {
            const n = (u8[i] << 16) | ((u8[i + 1] ?? 0) << 8) | (u8[i + 2] ?? 0);
            s += B64[(n >> 18) & 63] + B64[(n >> 12) & 63] + (i + 1 < u8.length ? B64[(n >> 6) & 63] : "=") + (i + 2 < u8.length ? B64[n & 63] : "=");
        }
        return s;
    };
    const b64d = (s) => {
        const clean = s.replace(/=+$/, ""), out = new Uint8Array(Math.floor(clean.length * 3 / 4));
        let o = 0;
        for (let i = 0; i < clean.length; i += 4) {
            const n = (B64.indexOf(clean[i]) << 18) | (B64.indexOf(clean[i + 1]) << 12) | ((B64.indexOf(clean[i + 2] ?? "A") & 63) << 6) | (B64.indexOf(clean[i + 3] ?? "A") & 63);
            if (o < out.length) out[o++] = (n >> 16) & 255;
            if (o < out.length) out[o++] = (n >> 8) & 255;
            if (o < out.length) out[o++] = n & 255;
        }
        return out;
    };

    class MlError extends Error {
        constructor(code, message, task) { super(code + ": " + message); this.name = "MlError"; this.code = code; this.task = task; }
    }
    const SECRET = new WeakMap();
    class MlSecret { toString() { return "<secret " + SECRET.get(this) + ">"; } }
    const secret = (name) => { const s = new MlSecret(); SECRET.set(s, name); return freeze(s); };
    class MlPointer {
        constructor(token, label, size) { this.token = token; this.label = label; this.size = size; freeze(this); }
        toString() { return this.token; }
    }

    const plain = (x) => x !== null && typeof x === "object" && !isArray(x) && !(x instanceof Uint8Array) && !(x instanceof MlPointer) && !(x instanceof MlSecret);
    const tagShaped = (d) => { const k = keys(d); return k.length === 1 && k[0].startsWith("$"); };
    const out = (x) => {
        if (x instanceof Uint8Array) return { $bytes: b64e(x) };
        if (x instanceof MlSecret) return { $secret: SECRET.get(x) };
        if (x instanceof MlPointer) return x.token;
        if (isArray(x)) return x.map(out);
        if (plain(x)) { const d = {}; for (const k of keys(x)) d[k] = out(x[k]); return tagShaped(d) ? { $: d } : d; }
        return x;
    };
    const into = (x) => {
        if (isArray(x)) return x.map(into);
        if (x === null || typeof x !== "object") return x;
        const k = keys(x);
        if (k.length === 1 && k[0] === "$") { const d = x.$; if (d && typeof d === "object" && !isArray(d)) { const r = {}; for (const j of keys(d)) r[j] = into(d[j]); return r; } return into(d); }
        if (k.length === 1 && k[0] === "$bytes" && typeof x.$bytes === "string") return b64d(x.$bytes);
        if (k.length === 1 && k[0] === "$secret" && typeof x.$secret === "string") return secret(x.$secret);
        const r = {}; for (const j of k) r[j] = into(x[j]); return r;
    };

    // What ml.vars.set keeps, in wire form, as an exec's is copied (ml-vars.ts varToWire): what JSON has no form for is refused by
    // name, never turned into null or {}.
    const describe = Object.getOwnPropertyDescriptor, proto = Object.getPrototypeOf, define = Object.defineProperty, OBJECT = Object.prototype;
    const kept = (value) => {
        if (value instanceof ArrayBuffer) value = new Uint8Array(value);
        if (value instanceof Uint8Array) {
            if (value.byteLength > ${VAR_BYTES}) throw new RangeError("ml.vars.set: the value is " + value.byteLength + " bytes, past the ${VAR_BYTES} one such value may have. Nothing was set.");
            return { $bytes: b64e(value) };
        }
        let chars = 0;
        const on = new Set();
        const refused = (what, path) => new TypeError("ml.vars.set: the value" + (path ? " has " + what + " at " + path.slice(0, 80) : " is " + what) + ", which cannot be kept. Use strings, finite numbers, booleans, null, arrays and plain objects, or bytes alone. Nothing was set.");
        const copy = (v, path, depth) => {
            chars += typeof v === "string" ? v.length + 2 : 1;
            if (chars > ${VAR_JSON_BYTES}) throw new RangeError("ml.vars.set: the value is past the ${VAR_JSON_BYTES} bytes of JSON one such value may have. Nothing was set.");
            if (v === null || typeof v === "string" || typeof v === "boolean") return v;
            if (typeof v === "number") { if (v - v === 0) return v; throw refused(String(v), path); }
            if (typeof v !== "object") throw refused(v === undefined ? "undefined" : "a " + typeof v, path);
            if (v instanceof MlPointer) return v.token;
            if (on.has(v)) throw refused("a cycle", path);
            if (depth >= ${VAR_DEPTH}) throw refused("more than ${VAR_DEPTH} levels", path);
            const p = proto(v);
            if (!isArray(v) && p !== null && p !== OBJECT) throw refused("a class instance", path);
            on.add(v);
            const own = (k, at) => {
                const d = describe(v, k);
                if (!d) throw refused("a hole", at);
                if (!("value" in d)) throw refused("a getter", at);
                return d.value;
            };
            let r;
            if (isArray(v)) { r = []; for (let i = 0; i < v.length; i++) { const at = path + "[" + i + "]"; r.push(copy(own(i, at), at, depth + 1)); } }
            else {
                r = {};
                for (const k of keys(v)) { chars += k.length + 3; const at = path + "." + k; define(r, k, { value: copy(own(k, at), at, depth + 1), enumerable: true, writable: true, configurable: true }); }
                if (tagShaped(r)) r = { $: r };
            }
            on.delete(v);
            return r;
        };
        return copy(value, "", 0);
    };

    let seq = 0;
    const call = async (name, args) => {
        const sent = name === "vars.set" && args.length > 1 ? [out(args[0]), kept(args[1])] : args.map(out);
        const mine = ++seq;
        const raw = await send(stringify({ seq: mine, call: name, args: sent }));
        let ans;
        try { ans = parse(raw); } catch { throw new MlError("Failed", "the answer was not readable"); }
        if (!ans || typeof ans !== "object" || ans.seq !== mine) throw new MlError("Failed", "the answer was for another call");
        if ("error" in ans) {
            const e = ans.error && typeof ans.error === "object" ? ans.error : {};
            throw new MlError(String(e.code ?? "Failed"), String(e.message ?? ""), typeof e.task === "string" ? e.task : undefined);
        }
        if ("pointer" in ans) { const p = ans.pointer && typeof ans.pointer === "object" ? ans.pointer : {}; return new MlPointer(String(p.token ?? ""), String(p.label ?? ""), Number(p.size) || 0); }
        if ("value" in ans) {
            const v = ans.value;
            if (name === "table" && v && typeof v === "object" && v.data && typeof v.data === "object" && "buf" in v.data)
                throw new MlError("Absent", "ml.table over a stored table or a /files/ file answers bytes this sandbox cannot read; use ml.dereference");
            if (ans.truncated) note("[ml." + name + ": this is a preview" + (typeof ans.size === "number" ? " of " + ans.size + " chars" : "") + ", not the whole value]");
            return into(v);
        }
        throw new MlError("Failed", "the answer carried no value, pointer or error");
    };

    const member = (name) => new Proxy(function () {}, {
        apply: (_t, _this, args) => call(name, args),
        get: (_t, k) => {
            if (typeof k !== "string" || k.startsWith("_") || name.includes(".")) return undefined;
            if (k === "then") return undefined;   // a member is not a thenable: awaiting one by mistake reads undefined, not a call
            return member(name + "." + k);
        },
        set: () => { throw new TypeError("ml is read-only"); },
        defineProperty: () => { throw new TypeError("ml is read-only"); },
        deleteProperty: () => { throw new TypeError("ml is read-only"); },
    });
    const ml = new Proxy({}, {
        get: (_t, k) => (typeof k !== "string" || k.startsWith("_") || k === "then") ? undefined : member(k),
        set: () => { throw new TypeError("ml is read-only"); },
        defineProperty: () => { throw new TypeError("ml is read-only"); },
        deleteProperty: () => { throw new TypeError("ml is read-only"); },
    });
    return [ml, MlError, MlPointer];
})`;
