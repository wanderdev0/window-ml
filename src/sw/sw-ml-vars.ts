// sw-ml-vars.ts — what one `ml.vars` call does (docs/spec/ONE_EXECUTOR.md, section 4), the same for every door that makes one.
//
// The names and bytes are vars-store.ts's. This adds what code may see of them: a name is found by its SHOWN form (the
// name with every registered value faked, by the forms read at that call), so no sentence and no listing gives a
// registered value out; the limits of one value; the buffer a read-only script's changes wait in; and the sentences.
//
// The caller says which run it is for from its own record, never from anything the code sent. It also decodes what the
// code passed into a {@link VarValue}, since each door carries values its own way.

import { INVISIBLE } from "../agent/security";
import { b64ToBytes } from "../contract/bytes-b64";
import type { TableLike } from "../table/table-data";
import { previewStoredArrow } from "./sw-values";
import { VAR_BYTES, VAR_JSON_BYTES, type VarsCallName } from "../ml/ml-vars";
import { mlPipe, type PipeLimits } from "../pointers/text-pipe";
import { ValueMissing, type Tombstone } from "../pointers/value-store";
import { VARS_NAMES, VARS_RUN_BYTES, VarsFull, type VarKind, type VarName, type VarOp, type VarsStore } from "../pointers/vars-store";
import { FakedKeysClash, fakeServedText, fakeValue, type FakedForm } from "../secret-fake";
import { WIRE_VALUE_CAP, WireError, fromWire } from "./ml-wire-serve";
import { FORMS_UNREADABLE } from "./worker-readonly-ml";

/** The most characters a name may have. */
export const VAR_NAME_CHARS = 128;
/** The most Arrow tables one buffer may hold stored and uncommitted. */
export const VAR_TABLES_WAITING = 16;
const QUOTED_CHARS = 64;
const LISTED_NAMES = 20;

/** A value as a door decoded it. `text` is JSON; a `table` is a row the offscreen document stored, under its own key. */
export type VarValue = { kind: "json"; text: string } | { kind: "bytes"; bytes: Uint8Array } | { kind: "table"; key: string; bytes: number };


/** Whether wire-form `v` holds a bytes tag. The object directly inside a wrap is data; what it holds is not exempt. */
function hasBytes(v: unknown): boolean {
    if (!v || typeof v !== "object") return false;
    if (Array.isArray(v)) return v.some(hasBytes);
    const o = v as Record<string, unknown>, keys = Object.keys(o);
    if (keys.length === 1 && keys[0] === "$bytes") return true;
    if (keys.length === 1 && keys[0] === "$" && o.$ && typeof o.$ === "object" && !Array.isArray(o.$)) return Object.values(o.$).some(hasBytes);
    return Object.values(o).some(hasBytes);
}

/**
 * Decode the value of a `set` that crossed the wire: a `$bytes` tag is bytes, anything else JSON.
 * @param v the argument in WIRE form (`WireMember.wireArgs`), a copy, so a finite tree of plain data
 * @throws WireError when it has bytes inside another value, or a tag that is not base64
 */
export function varValueOf(v: unknown): VarValue {
    const b64 = v && typeof v === "object" && Object.keys(v).length === 1 ? (v as { $bytes?: unknown }).$bytes : undefined;
    if (typeof b64 === "string") {
        const bytes = b64ToBytes(b64);
        if (!bytes) throw new WireError("BadRequest", "ml.vars.set: the bytes are not valid base64. Nothing was set.");
        return { kind: "bytes", bytes };
    }
    if (hasBytes(v)) throw new WireError("BadRequest", "ml.vars.set: a value cannot have bytes inside it. Set the bytes under a name of their own. Nothing was set.");
    return { kind: "json", text: JSON.stringify(fromWire(v)) };
}

/** One change that waits: a set with its bytes (a table's are stored already), or a delete. */
type Waiting = { op: "delete" } | { op: "set"; kind: VarKind; bytes: number; blob?: Blob; key?: string };

/** The changes of one read-only script, by stored name. Its own reads see them; the store does not, until {@link commitVars}. */
export class VarsBuffer {
    readonly changes = new Map<string, Waiting>();
    /** The commit's id: the same buffer committed twice applies once. A cell's is its wire client's handle, by which the
     *  offscreen document asks whether a commit landed before the worker went (cell-vars.ts). */
    id: string = crypto.randomUUID();
}

/** Who calls, and with what. */
export interface VarsCall {
    store: VarsStore;
    /** The run, from the caller's own record of the code that called. */
    run: string;
    /** The forms with the session's fakes, read for THIS call, or null when they could not be read: every call is refused. */
    forms: readonly FakedForm[] | null;
    /** The language, for the one sentence that spells a call. */
    lang: "js" | "py";
    /** A read-only script's buffer. Absent: a change applies at once. */
    buffer?: VarsBuffer;
    /** The caller's budget, charged for what a read copies or a pipe scans. */
    limits?: PipeLimits;
    /** Read a stored table as this door answers one. Absent: this code has no reader for a table. */
    table?: (n: { key: string; bytes: number; name: string }) => unknown;
}

/** A name of the run as this call sees it: the buffer's changes over what is stored. */
interface Seen { name: string; shown: string; kind: VarKind; bytes: number; held: boolean; stored?: VarName; waiting?: Waiting & { op: "set" } }

/** Characters JSON leaves raw that draw nothing, reorder what is around them, or break a line. */
const UNSEEN = new RegExp(`[\\p{Cc}\\p{Cs}\\p{Zl}\\p{Zp}]|${INVISIBLE.source}`, "gu");

/**
 * A name as a sentence quotes it: a JSON string on one line, cut at 64 characters, with every character that is not
 * drawn, or that reorders its neighbours, written as its escape.
 * @param shown the name, already faked
 */
export function quoteName(shown: string): string {
    const chars = [...shown];
    const cut = chars.length > QUOTED_CHARS ? `${chars.slice(0, QUOTED_CHARS).join("")}…` : shown;
    return JSON.stringify(cut).replace(UNSEEN, (ch) => Array.from({ length: ch.length }, (_, i) => `\\u${ch.charCodeAt(i).toString(16).padStart(4, "0")}`).join(""));
}

const num = (n: number): string => n.toLocaleString("en-US");

/** The forms, or the refusal every call answers without them. */
function formsOf(c: VarsCall): readonly FakedForm[] {
    if (!c.forms) throw new WireError("Failed", `ml.vars: ${FORMS_UNREADABLE}`);
    return c.forms;
}

/** Every name of the run as this call sees it, sorted by its stored form. */
async function seen(c: VarsCall): Promise<{ names: Seen[]; restored: boolean }> {
    const forms = formsOf(c);
    const { names, restored } = await c.store.list(c.run);
    const all = new Map<string, Seen>(names.map((n) => [n.name, { name: n.name, shown: fakeServedText(n.name, forms), kind: n.kind, bytes: n.bytes, held: n.held, stored: n }]));
    for (const [name, w] of c.buffer?.changes ?? []) {
        if (w.op === "delete") all.delete(name);
        else all.set(name, { name, shown: fakeServedText(name, forms), kind: w.kind, bytes: w.bytes, held: true, waiting: w });
    }
    return { names: [...all.values()], restored };
}

/** A name the code passed, as a string and in its shown form. */
function named(c: VarsCall, name: unknown): string {
    if (typeof name !== "string") throw new WireError("BadRequest", "ml.vars: a name is a string");
    return fakeServedText(name, formsOf(c));
}

/** The one name shown as `shown`, or none; more than one is refused, never one picked. */
function theOne(names: readonly Seen[], shown: string): Seen | undefined {
    const hits = names.filter((n) => n.shown === shown);
    if (hits.length > 1) throw new WireError("Refused", `${quoteName(shown)} stands for more than one name in ml.vars, because a registered secret is hidden in each. Nothing was read or changed. Use a new name.`);
    return hits[0];
}

/** The shown names whose values can be read, each once, by code unit. */
const shownOf = (names: readonly Seen[]): string[] => [...new Set(names.filter((n) => n.held).map((n) => n.shown))].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

/** Why a name that is not set cannot be read, with this run's own names. */
function unknown(shown: string, names: readonly Seen[], restored: boolean): WireError {
    const have = shownOf(names);
    const more = have.length - LISTED_NAMES;
    const list = have.length ? `It has: ${have.slice(0, LISTED_NAMES).map(quoteName).join(", ")}${more > 0 ? ` and ${more} more` : ""}.` : "";
    return new WireError("NotFound", restored
        ? `This session was restored from the archive and its ml.vars did not come back with it, so ${quoteName(shown)} is not set. Set it again.${list ? ` ${list}` : ""}`
        : `ml.vars has no ${quoteName(shown)} in this run. ${list || "Nothing has been set."}`);
}

/** Why a name that was set cannot be read. */
function evicted(shown: string, why: Tombstone | null): WireError {
    const q = quoteName(shown);
    return new WireError("Evicted", why?.reason === "budget" ? `${q} was set in this run, but its value was evicted to keep the value store within its storage budget. Set it again.`
        : why?.reason === "idle" ? `${q} was set in this run, but its value was evicted after going unread for a day. Set it again.`
        : `${q} was set in this run, but its value is no longer stored. Set it again.`);
}

/**
 * Read a table for a script: its preview, for the door to give a reader. For {@link VarsCall.table} of a JS door.
 * @param n the row and the quoted name
 * @param forms the call's forms
 */
export async function varsTable(n: { key: string; name: string }, forms: readonly FakedForm[]): Promise<TableLike> {
    const t = await previewStoredArrow(n.key, forms).catch((e) => { throw e instanceof ValueMissing ? new WireError("Evicted", `${n.name} was set in this run, but its value is no longer stored. Set it again.`) : e; });
    if (!t) throw new WireError("Failed", `${n.name} cannot be read: what was stored under it is not a valid Arrow table. Set it again.`);
    return t;
}

/** The bytes of a name this call sees. */
async function bytesFor(c: VarsCall, n: Seen): Promise<Blob> {
    if (n.waiting?.blob) return n.waiting.blob;
    const key = n.waiting?.key ?? n.stored!.key;
    if (!n.held) throw evicted(n.shown, await c.store.whyGone(key));
    try { return await c.store.read({ key }); }
    catch (e) { throw e instanceof ValueMissing ? evicted(n.shown, e.tombstone) : e; }
}

/** An answer past what one read gives. */
function tooLarge(c: VarsCall, q: string, chars: number, piped: boolean): WireError {
    if (piped) return new WireError("TooLarge", `What the pipe leaves of ${q} is ${num(chars)} characters, past the ${num(WIRE_VALUE_CAP)} one read answers. Narrow the pipe.`);
    return new WireError("TooLarge", `${q} is ${num(chars)} characters, past the ${num(WIRE_VALUE_CAP)} one read answers. Read part of it: ml.vars.get(${q}, ${c.lang === "py" ? 'pipe="…"' : '{ pipe: "…" }'}).`);
}

/**
 * Read a name's value, faked with this call's forms: JSON as data, bytes as a `Uint8Array`, a table as the door reads
 * one. Never a cut value presented as whole.
 * @param c the call
 * @param name the name, by the form `keys()` gives
 * @param pipe the pipe dialect's stages, run over a string as it is and over any other JSON value as its JSON text
 * @throws WireError `NotFound`, `Evicted`, `TooLarge`, or what the pipe or the budget threw
 */
export async function varsGet(c: VarsCall, name: unknown, pipe?: string | string[] | null): Promise<unknown> {
    const shown = named(c, name), forms = formsOf(c);
    if (pipe != null && typeof pipe !== "string" && !(Array.isArray(pipe) && pipe.every((x) => typeof x === "string"))) throw new WireError("BadRequest", "ml.vars.get: a pipe is a string or an array of strings");
    const { names, restored } = await seen(c);
    const n = theOne(names, shown);
    if (!n) throw unknown(shown, names, restored);
    const q = quoteName(shown), piped = pipe != null && pipe.length > 0;
    if (n.kind === "table") {
        if (piped) throw new WireError("BadRequest", `${q} holds a table, which a pipe does not read. Read it without a pipe, then use its col or records.`);
        if (!c.table) throw new WireError("Absent", `${q} holds a table, which this code cannot read.`);
        const key = n.waiting?.key ?? n.stored!.key;
        if (!n.held) throw evicted(n.shown, await c.store.whyGone(key));
        c.limits?.charge?.(n.bytes);
        return c.table({ key, bytes: n.bytes, name: q });
    }
    if (n.kind === "bytes") {
        if (piped) throw new WireError("BadRequest", `${q} holds bytes, and a pipe reads text. Read it without a pipe.`);
        const blob = await bytesFor(c, n);
        c.limits?.charge?.(blob.size);
        return fakeValue(new Uint8Array(await blob.arrayBuffer()), forms);
    }
    const blob = await bytesFor(c, n);
    // Charged before the text is made: reading it, faking it and parsing it are work, whatever the pipe leaves.
    c.limits?.charge?.(blob.size);
    let value: unknown;
    try { value = fakeValue(JSON.parse(await blob.text()), forms); }
    catch (e) { throw e instanceof FakedKeysClash ? new WireError("Failed", e.message) : e; }
    if (piped) {
        const out = mlPipe(typeof value === "string" ? value : JSON.stringify(value), pipe, c.limits);
        if (out.length > WIRE_VALUE_CAP) throw tooLarge(c, q, out.length, true);
        return out;
    }
    const chars = JSON.stringify(value).length;
    if (chars > WIRE_VALUE_CAP) throw tooLarge(c, q, chars, false);
    return value;
}

/**
 * The names whose values can be read, in the form code sees, sorted by code unit. A form that stands for several names
 * is listed once.
 * @param c the call
 */
export async function varsKeys(c: VarsCall): Promise<string[]> {
    return shownOf((await seen(c)).names);
}

/** Refuse a name that a listing or a sentence could not show as it is. */
function checkName(shown: string): void {
    const q = quoteName(shown), length = [...shown].length;
    if (!length) throw new WireError("BadRequest", "ml.vars.set: a name has at least one character. Nothing was set.");
    if (length > VAR_NAME_CHARS) throw new WireError("BadRequest", `ml.vars.set: ${q} is ${num(length)} characters, past the ${VAR_NAME_CHARS} a name may have. Nothing was set.`);
    if (shown.search(UNSEEN) >= 0) throw new WireError("BadRequest", `ml.vars.set: ${q} has a control, direction or invisible character, which a name may not have. Nothing was set.`);
}

/** Refuse a value past its kind's limit. */
function checkSize(q: string, kind: VarKind, bytes: number): void {
    const cap = kind === "json" ? VAR_JSON_BYTES : kind === "bytes" ? VAR_BYTES : VARS_RUN_BYTES;
    if (bytes <= cap) return;
    const what = kind === "json" ? " of JSON" : kind === "table" ? " as a table" : "";
    throw new WireError("TooLarge", `${q} is ${num(bytes)} bytes${what}, past the ${num(cap)} one such value may have. Nothing was set.${kind === "bytes" ? " Larger bytes go in a file under /files/agent." : ""}`);
}

/** The refusal of a change past one of the run's limits. */
const full = (limit: "bytes" | "names", wanted: number): WireError => new WireError("TooLarge", limit === "bytes"
    ? `ml.vars would hold ${num(wanted)} bytes in this run, past the ${num(VARS_RUN_BYTES)} it may. Nothing was set. Delete a name first.`
    : `ml.vars would hold ${num(wanted)} names in this run, past the ${VARS_NAMES} it may. Nothing was set. Delete a name first.`);

/**
 * Delete stored rows no name holds. One that cannot be deleted stays, counted against the value store's quota, until the
 * sweep takes it: that is no reason to fail the call, to replace its refusal, or to undo the set that made the row old.
 */
const letGo = (c: Pick<VarsCall, "store" | "run">, keys: readonly string[]): Promise<void> => c.store.drop(c.run, keys).catch(() => {});

/** Apply ops now, a limit passed said as its sentence. */
async function apply(c: VarsCall, ops: readonly VarOp[], id: string): Promise<void> {
    try { await c.store.commit(c.run, ops, id); }
    catch (e) { throw e instanceof VarsFull ? full(e.limit, e.wanted) : e; }
}

/**
 * Set a name, at once or in the call's buffer. A name already shown as this one is the one written; a new name is
 * stored in its shown form, so no registered value is kept in a name.
 * @param c the call
 * @param name the name
 * @param value its value, decoded by the door. A `table`'s stored row is deleted when the set is refused
 * @throws WireError when the name, the value's size or a limit of the run refuses it; nothing is changed then
 */
export async function varsSet(c: VarsCall, name: unknown, value: VarValue): Promise<void> {
    const table = value.kind === "table" ? value.key : undefined;
    try {
        const shown = named(c, name);
        checkName(shown);
        const blob = value.kind === "json" ? new Blob([value.text]) : value.kind === "bytes" ? new Blob([value.bytes as Uint8Array<ArrayBuffer>]) : undefined;
        const bytes = value.kind === "table" ? value.bytes : blob!.size;
        checkSize(quoteName(shown), value.kind, bytes);
        const { names } = await seen(c);
        const at = theOne(names, shown)?.name ?? shown;
        if (!c.buffer) {
            const key = table ?? await c.store.stage(c.run, blob!, value.kind);
            try { await apply(c, [{ op: "set", name: at, key, kind: value.kind }], crypto.randomUUID()); }
            catch (e) { await letGo(c, [key]); throw e; }
            return;
        }
        // From here to the buffer's change nothing is awaited but the drop of what it replaces, so the figures hold.
        const changes = c.buffer.changes, others = names.filter((n) => n.name !== at && !changes.has(n.name)).map((n) => (n.held ? n.bytes : 0))
            .concat([...changes].flatMap(([k, w]) => (k !== at && w.op === "set" ? [w.bytes] : [])));
        if (others.length + 1 > VARS_NAMES) throw full("names", others.length + 1);
        const total = others.reduce((a, b) => a + b, bytes);
        if (total > VARS_RUN_BYTES) throw full("bytes", total);
        const old = changes.get(at), oldKey = old?.op === "set" ? old.key : undefined;
        if (table && [...changes].filter(([k, w]) => k !== at && w.op === "set" && w.key).length >= VAR_TABLES_WAITING)
            throw new WireError("TooLarge", `This code has set ${VAR_TABLES_WAITING} tables in ml.vars that are not kept until it ends, the most it may. Nothing was set.`);
        // Deleted and set again: last in the order it is applied in.
        changes.delete(at);
        changes.set(at, { op: "set", kind: value.kind, bytes, ...(blob ? { blob } : {}), ...(table ? { key: table } : {}) });
        if (oldKey && oldKey !== table) await letGo(c, [oldKey]);
    } catch (e) {
        if (table) await letGo(c, [table]);
        throw e;
    }
}

/**
 * Delete a name, at once or in the call's buffer. One that is not set is not an error.
 * @param c the call
 * @param name the name, by the form `keys()` gives
 */
export async function varsDelete(c: VarsCall, name: unknown): Promise<void> {
    const shown = named(c, name);
    const n = theOne((await seen(c)).names, shown);
    if (!n) return;
    if (!c.buffer) return apply(c, [{ op: "delete", name: n.name }], crypto.randomUUID());
    const key = n.waiting?.key;
    if (n.stored) c.buffer.changes.set(n.name, { op: "delete" });
    // A name only the buffer has is forgotten; one the store has too keeps a delete.
    else if ((await c.store.list(c.run)).names.some((s) => s.name === n.name)) c.buffer.changes.set(n.name, { op: "delete" });
    else c.buffer.changes.delete(n.name);
    if (key) await letGo(c, [key]);
}

/**
 * Answer one call by its name, for a door that has it in wire form.
 * @param c the call
 * @param name which one
 * @param args its arguments in WIRE form, a copy: plain data and its tags
 * @returns the answer, not yet in wire form
 */
export async function varsAnswer(c: VarsCall, name: VarsCallName, args: readonly unknown[]): Promise<unknown> {
    switch (name) {
        case "get": {
            const o = args[1];
            return varsGet(c, args[0], o && typeof o === "object" ? (o as { pipe?: string | string[] | null }).pipe : null);
        }
        case "keys": return varsKeys(c);
        case "delete": return varsDelete(c, args[0]);
        case "set":
            if (args.length < 2) throw new WireError("BadRequest", "ml.vars.set takes a name and a value. Nothing was set.");
            return varsSet(c, args[0], varValueOf(args[1]));
    }
}

/**
 * Apply a buffer's changes in one transaction: the script ended for good. All of them or none.
 * @param c the call, whose `buffer` is not read
 * @param buffer the script's buffer, empty afterwards
 * @throws WireError when the run's limits no longer hold them, another script having set names meanwhile
 */
export async function commitVars(c: Pick<VarsCall, "store" | "run">, buffer: VarsBuffer): Promise<void> {
    if (!buffer.changes.size) return;
    const ops: VarOp[] = [], staged: string[] = [];
    try {
        for (const [name, w] of buffer.changes) {
            if (w.op === "delete") { ops.push({ op: "delete", name }); continue; }
            const key = w.key ?? await c.store.stage(c.run, w.blob!, w.kind);
            staged.push(key);
            ops.push({ op: "set", name, key, kind: w.kind });
        }
        await apply(c as VarsCall, ops, buffer.id);
    } catch (e) {
        await letGo(c, staged);
        throw e;
    } finally { buffer.changes.clear(); }
}

/**
 * Forget a buffer's changes: the script goes to the person or to another leg, or its turn was stopped.
 * @param c the store and the run
 * @param buffer the script's buffer, empty afterwards
 */
export async function dropVars(c: Pick<VarsCall, "store" | "run">, buffer: VarsBuffer): Promise<void> {
    const keys = [...buffer.changes.values()].flatMap((w) => (w.op === "set" && w.key ? [w.key] : []));
    buffer.changes.clear();
    await letGo(c, keys);
}

/**
 * What a buffer would change, for the sentence that says it was kept or lost: names as code sees them, quoted.
 * @param buffer the buffer
 * @param forms this moment's forms, or null when they cannot be read: counts are given then, never a name
 * @returns `set "a", "b", delete "old"`, or `2 names set, 1 deleted`
 */
export function changesSaid(buffer: { changes: ReadonlyMap<string, { op: "set" | "delete" }> }, forms: readonly FakedForm[] | null): string {
    const of = (op: Waiting["op"]): string[] => [...buffer.changes].flatMap(([name, w]) => (w.op === op ? [name] : []));
    const sets = of("set"), deletes = of("delete");
    if (!forms) return [sets.length ? `${sets.length} name${sets.length === 1 ? "" : "s"} set` : "", deletes.length ? `${deletes.length} deleted` : ""].filter(Boolean).join(", ");
    const list = (names: string[]): string => names.slice(0, LISTED_NAMES).map((n) => quoteName(fakeServedText(n, forms))).join(", ") + (names.length > LISTED_NAMES ? ` and ${names.length - LISTED_NAMES} more` : "");
    return [sets.length ? `set ${list(sets)}` : "", deletes.length ? `delete ${list(deletes)}` : ""].filter(Boolean).join(", ");
}
