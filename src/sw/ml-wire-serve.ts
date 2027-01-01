// ml-wire-serve.ts — answering one `ml` call that arrived as a message: the clients, the checks, the copy out, the ask.

// The worker-free half of the wire (docs/spec/ML_WIRE.md), so its rules are tested without a worker: which client may
// call what is decided by the MEMBERS it is handed (sw-ml-wire.ts builds them per realm), and this file guarantees what
// crosses back. An answer is rebuilt from own data properties into fresh plain objects, so nothing the member returned
// (a function, a proxy, a class instance, a getter) reaches the client: only its data does.

import type { AskSite, MlWireAnswer, MlWireErrorCode, MlWirePointer, MlWireRequest, WireRealm } from "../contract";
import { sentSiteOf } from "../ask-values";
import { MAX_STRING, PIPE_CHARS_PER_STEP, STEP_BUDGET } from "../readonly-exec/limits";
import { bytesToB64 } from "../contract/bytes-b64";
import type { CodeCell } from "./task-waits";
import type { PipeLimits } from "../pointers/text-pipe";

/** The largest value a call answers in full, as JSON characters; past it, a pointer read answers its pointer instead.
 *  One megabyte: chrome serialises each message as JSON, and a cell awaiting more than this wants a pipe, not the bytes. */
export const WIRE_VALUE_CAP = 1 << 20;

/** A per-call decision on a gated member: run it, refuse it, or ask the person and wait for `decided`. */
export type WireGateDecision = { allow: true } | { deny: string } | { ask: string; decided: Promise<boolean> };

/** One member a client may call: its function over the copied arguments, and, for a gated member, the gate. */
export interface WireMember {
    run: (...args: unknown[]) => unknown;
    /** `run` for a call that came with the site it was made at (display only, `AskSite`): a member that can raise an ask
     *  puts it on the ask. The site is checked here, and a call with none (or a bad one) uses `run`. */
    at?: (site: AskSite, ...args: unknown[]) => unknown;
    gate?: (args: readonly unknown[]) => Promise<WireGateDecision>;
    /** Hand it the arguments still in WIRE form, for a member that keeps bytes apart from data: once unwrapped, bytes and
     *  the dict `{"$bytes": "…"}` have one shape. They are copied and checked for handles as any member's are. */
    wireArgs?: true;
    /** Left out of the list of members an unknown call is answered with: a member no text a model reads names yet. */
    unlisted?: true;
}

/** The refusal of a call whose client the worker does not have, or whose sender is not the client's: one text, so neither is told apart. */
export const WIRE_UNKNOWN_CLIENT = "this sender cannot call ml over the wire";

/** What a member returns to answer with a pointer instead of a value: built by {@link wirePointer}. */
const POINTER = Symbol("wire pointer");
/** What a member returns to answer with a stored table: built by {@link wireTable}. */
const TABLE = Symbol("wire table");

/**
 * Mark a member's result as a pointer: the value stays in the run's store, and the client gets its token.
 * @param p the token, its label and its size in bytes
 * @returns the marker {@link serveWireCall} answers as `pointer`
 */
export function wirePointer(p: MlWirePointer): unknown {
    return { [POINTER]: { token: String(p.token), label: String(p.label), size: Number(p.size) || 0 } };
}

/**
 * Mark a member's result as a stored table: the offscreen document reads its bytes, fakes them and hands them to the cell.
 * @param t its row's key, and its name faked and quoted
 * @returns the marker {@link serveWireCall} answers as `table`
 */
export function wireTable(t: { key: string; name: string }): unknown {
    return { [TABLE]: { key: String(t.key), name: String(t.name) } };
}

/** Thrown by a member to answer with a specific error code rather than `Failed`. */
export class WireError extends Error {
    readonly code: MlWireErrorCode;
    /** For `Detached`: the task the call runs on as (sw-tasks.ts), which the cell's `MlError.task` carries. */
    readonly task?: string;
    constructor(code: MlWireErrorCode, message: string, task?: string) { super(message); this.code = code; if (task !== undefined) this.task = task; }
}

/** How long a call waits on the person before it fails: the dialect's step budget does not run while it waits, so this
 *  wall-clock cap is what ends a card nobody answers (docs/spec/ML_WIRE.md, "Per-call asking"). Five minutes. */
export const ASK_TIMEOUT_MS = 5 * 60_000;

/** How deep a value may nest before it is refused rather than copied. */
const MAX_DEPTH = 64;

/** Set an OWN data property, whatever the key: `out[k] = …` would run the `__proto__` setter for `k === "__proto__"`,
 *  dropping the key and swapping the copy's prototype for the value. */
const defineOwn = (out: Record<string, unknown>, k: string, value: unknown): void => {
    Object.defineProperty(out, k, { value, enumerable: true, writable: true, configurable: true });
};

/** A tag is a single-key object whose key starts with `$` (ML_WIRE.md, "What crosses"). */
const isTagShaped = (o: Record<string, unknown>): boolean => {
    const keys = Object.keys(o);
    return keys.length === 1 && keys[0].startsWith("$");
};

/**
 * Unwrap the one level of `{ "$": <object> }` a tag-shaped data value crossed wrapped as, recursively through
 * arrays and objects. Tags proper (`$bytes`, `$secret`) are left as they are: they are the encoding, not data.
 * @param v the value as it arrived on the wire
 * @returns the unwrapped copy
 */
export function fromWire(v: unknown): unknown {
    if (Array.isArray(v)) return v.map(fromWire);
    if (v && typeof v === "object") {
        const o = v as Record<string, unknown>;
        const keys = Object.keys(o);
        // Exactly one level: the wrapped object's own contents are unwrapped, but the object itself is DATA, so
        // `{"$": {"$": 1}}` is the data `{"$": 1}` and `{"$": {"$secret": "s"}}` is a dict, never a handle.
        if (keys.length === 1 && keys[0] === "$") {
            const inner = o.$;
            if (inner && typeof inner === "object" && !Array.isArray(inner)) {
                const out: Record<string, unknown> = {};
                for (const k of Object.keys(inner)) defineOwn(out, k, fromWire((inner as Record<string, unknown>)[k]));
                return out;
            }
            return fromWire(inner);
        }
        const out: Record<string, unknown> = {};
        for (const k of keys) defineOwn(out, k, fromWire(o[k]));
        return out;
    }
    return v;
}

/**
 * A fresh plain-data copy of `v`: JSON values, arrays and objects from OWN enumerable data properties, bytes as
 * `{ $bytes: base64 }`. A function, a symbol, a bigint, an accessor, a cycle or a class instance is refused, so the copy
 * is never a live object and never a proxy, whatever `v` was.
 *
 * TAG WRAPPING (ML_WIRE.md, "What crosses"): a plain object whose copy is tag-shaped (one key starting with `$`)
 * crosses wrapped as `{ "$": <object> }`, so the receiver's unwrap returns exactly the data and a value that
 * looks like a tag is never read as one. Bytes are the exception: they ARE the `$bytes` tag, not data.
 * @param v the value
 * @param depth how deep the copy already is
 * @param seen the objects on the current path, for cycles
 * @param wrap false for a value ALREADY in wire form (a cell's arguments): copied and checked, never wrapped a second time
 * @returns the copy
 */
export function toWire(v: unknown, depth = 0, seen: Set<object> = new Set(), wrap = true): unknown {
    if (v === null || typeof v === "boolean" || typeof v === "string") return v;
    if (typeof v === "number") return Number.isFinite(v) ? v : null;
    if (v === undefined) return null;
    if (typeof v !== "object") throw new WireError("Failed", `a ${typeof v} cannot cross the wire`);
    if (depth > MAX_DEPTH) throw new WireError("Failed", "the value nests too deeply to cross the wire");
    if (seen.has(v)) throw new WireError("Failed", "the value is cyclic and cannot cross the wire");
    // Kinds are read STRUCTURALLY, never by `instanceof`: a value from another realm (a vm context, a frame) is still
    // an array or a plain object, and a class can be named anything.
    const tag = Object.prototype.toString.call(v);
    if (tag === "[object ArrayBuffer]" || ArrayBuffer.isView(v)) {
        const bytes = ArrayBuffer.isView(v) ? new Uint8Array(v.buffer, v.byteOffset, v.byteLength) : new Uint8Array(v as ArrayBuffer);
        return { $bytes: bytesToB64(bytes) };
    }
    seen.add(v);
    try {
        if (Array.isArray(v)) {
            const out: unknown[] = [];
            for (let i = 0; i < v.length; i++) {
                const d = Object.getOwnPropertyDescriptor(v, i);
                if (d && !("value" in d)) throw new WireError("Failed", "an accessor cannot cross the wire");
                out.push(toWire(d?.value, depth + 1, seen, wrap));
            }
            return out;
        }
        // A plain object's prototype is null or SOME realm's Object.prototype (whose own prototype is null); a class
        // instance's is its class's.
        const proto = Object.getPrototypeOf(v);
        if (proto !== null && (Object.getPrototypeOf(proto) !== null || tag !== "[object Object]")) throw new WireError("Failed", `a ${proto?.constructor?.name || "class"} instance cannot cross the wire`);
        const out: Record<string, unknown> = {};
        for (const k of Object.keys(v)) {
            const d = Object.getOwnPropertyDescriptor(v, k)!;
            if (!("value" in d)) throw new WireError("Failed", "an accessor cannot cross the wire");
            if (d.value === undefined || typeof d.value === "function") {
                if (typeof d.value === "function") throw new WireError("Failed", "a function cannot cross the wire");
                continue;
            }
            defineOwn(out, k, toWire(d.value, depth + 1, seen, wrap));
        }
        // Data that looks like a tag crosses wrapped one level (ML_WIRE.md). `{ "$": … }` itself is the wrap, not data.
        return wrap && isTagShaped(out) ? { $: out } : out;
    } finally {
        seen.delete(v);
    }
}

/**
 * The objects in WIRE-FORM `v` that are secret handles: an own `$secret` key (docs/spec/SECRET_HANDLES.md), at any
 * depth, with ONE exemption: the object directly inside a `{ "$": {…} }` wrap that is not itself within a wrap's
 * contents. That object is a tag-shaped dict the facade wrapped one level, which {@link fromWire} unwraps to data.
 * Within a wrap's contents nothing is exempt, nested wraps included: a handle is never data, so data that nests
 * tag-shaped dicts inside each other is refused (fail closed) rather than risk passing a handle on as one.
 * @param v the value as it arrived on the wire, before {@link fromWire}; a {@link toWire} copy, so a finite tree
 * @param inWrap whether `v` lies within a wrap's contents
 * @returns each handle object, in encounter order
 */
function handlesIn(v: unknown, inWrap = false, out: Record<string, unknown>[] = []): Record<string, unknown>[] {
    if (!v || typeof v !== "object") return out;
    if (Array.isArray(v)) { for (const x of v) handlesIn(x, inWrap, out); return out; }
    const o = v as Record<string, unknown>;
    const keys = Object.keys(o);
    if (!inWrap && keys.length === 1 && keys[0] === "$" && o.$ && typeof o.$ === "object" && !Array.isArray(o.$)) {
        for (const x of Object.values(o.$)) handlesIn(x, true, out);
        return out;
    }
    if (Object.prototype.hasOwnProperty.call(o, "$secret")) out.push(o);
    for (const x of Object.values(o)) handlesIn(x, inWrap, out);
    return out;
}

/** An error answer, with its text through `scrub` (the server URL, the key and the model filter never cross). */
async function fail(seq: number, code: MlWireErrorCode, message: string, scrub: (s: string, code?: MlWireErrorCode) => Promise<string>, task?: string): Promise<MlWireAnswer> {
    return { seq, error: { code, message: await scrub(message, code), ...(task !== undefined ? { task } : {}) } };
}

/**
 * A member's failure as the cell reads it: it names the member, once. Many members' own errors begin with the call.
 * @param name the member
 * @param message what it threw
 * @returns the message, beginning with `ml.<name>`
 */
function namedOnce(name: string, message: string): string {
    return message.startsWith(`ml.${name}: `) || message.startsWith(`ml.${name}(`) ? message : `ml.${name}: ${message}`;
}

/** Run a member and turn its result, or its throw, into the answer: its value or pointer through `fake` (ruling 133),
 *  whose throw fails the call, so nothing it could not mask crosses. */
async function answerOf(seq: number, name: string, member: WireMember, args: unknown[], scrub: (s: string, code?: MlWireErrorCode) => Promise<string>, fake: WireServeContext["fake"], site?: AskSite): Promise<MlWireAnswer> {
    let result: unknown;
    try {
        result = await (site && member.at ? member.at(site, ...args) : member.run(...args));
    } catch (e) {
        if (e instanceof WireError) return fail(seq, e.code, e.message, scrub, e.task);
        return fail(seq, "Failed", namedOnce(name, (e as Error)?.message || String(e)), scrub);
    }
    const p = result && typeof result === "object" ? (result as { [POINTER]?: MlWirePointer })[POINTER] : undefined;
    const t = result && typeof result === "object" ? (result as { [TABLE]?: { key: string; name: string } })[TABLE] : undefined;
    if (t) return { seq, table: { ...t } };
    try {
        if (p) return { seq, pointer: fake ? fake({ ...p }) as MlWirePointer : { ...p } };
        return { seq, value: fake ? fake(toWire(result)) : toWire(result) };
    } catch (e) {
        return fail(seq, (e as WireError).code ?? "Failed", namedOnce(name, (e as Error).message), scrub);
    }
}

/**
 * The size of a call's arguments as the wire measures them, in characters: a string's length, a key's length, a few
 * characters for a number, boolean or null, a byte view as its base64 form. Stops walking once the sum passes `cap`,
 * so measuring never costs more than the budget it is measured against. Unwalkable shapes (a cycle, a getter) are left
 * to the copy to refuse, which this walk does not follow past `MAX_DEPTH`.
 * @param v the arguments as they arrived
 * @param cap the size past which the exact figure no longer matters
 * @returns the size, or a value past `cap` when it is larger
 */
export function wireSize(v: unknown, cap: number, depth = 0): number {
    if (typeof v === "string") return v.length;
    if (v === null || typeof v !== "object") return v === undefined ? 0 : 5;
    if (depth > MAX_DEPTH) return 0;
    if (Object.prototype.toString.call(v) === "[object ArrayBuffer]" || ArrayBuffer.isView(v)) return Math.ceil((v as ArrayBufferView).byteLength * 4 / 3);
    let n = 0;
    const items = Array.isArray(v) ? v : Object.keys(v).flatMap((k) => { n += k.length; return [Object.getOwnPropertyDescriptor(v, k)?.value]; });
    for (const x of items) if ((n += wireSize(x, cap - n, depth + 1)) > cap) return n;
    return n;
}

/** How a client's budget is charged for a call's arguments: what is left, in characters, and the charge itself (which
 *  throws a {@link WireError} `OverBudget` when it crosses what is left). */
export interface WireArgsMeter { room(): number; charge(chars: number): void }

/** How a call is answered: the members this client may call, the run it is bound to, and where later answers go. */
export interface WireServeContext {
    /** The run the client was opened for, or null for a client with none. */
    run: string | null;
    /** The members of the client's realm, by name. A name not here is ABSENT. */
    members: Readonly<Record<string, WireMember>>;
    /** The final answer to a call that answered `ask` first. */
    later: (answer: MlWireAnswer) => void;
    /** Whether the client is still open: a call that waited on the person runs only if it is when they decide. */
    isOpen: () => boolean;
    /** How long a card may wait unanswered before the call fails (not the script). Default {@link ASK_TIMEOUT_MS}. */
    askTimeoutMs?: number;
    /** The client's budget for a call's arguments: charged once per call, before they are copied. Absent: not charged. */
    argsMeter?: WireArgsMeter;
    /** Scrub an error's text before it crosses, by its code (sw-scrub.ts `forCodeError` in the worker). */
    scrub: (text: string, code?: MlWireErrorCode) => Promise<string>;
    /** Every answer's value or pointer, in wire form, with each registered value replaced by the session's fake
     *  (ruling 133; secret-fake.ts `fakeValue`), the first answer and the one after an `ask` alike. A throw fails the
     *  call with its message. Absent: the answer crosses as the member gave it. */
    fake?: (v: unknown) => unknown;
    /** Told the member of each call that names one the client has, for the cell's recorded facts (CELL_FACTS.md). It
     *  only counts: nothing it does changes the answer. */
    onCall?: (name: string) => void;
}

/**
 * Answer one wire request for a client the caller has already verified by its sender and handle.
 * @param req the request as it arrived
 * @param ctx the client's run, members, later channel and scrubber
 * @returns the first answer; for `ask`, the final one goes to `ctx.later`
 */
export async function serveWireCall(req: Partial<MlWireRequest> | null | undefined, ctx: WireServeContext): Promise<MlWireAnswer> {
    const seq = typeof req?.seq === "number" && Number.isSafeInteger(req.seq) && req.seq >= 0 ? req.seq : -1;
    if (seq < 0 || typeof req?.call !== "string" || !Array.isArray(req.args)) return fail(Math.max(seq, 0), "BadRequest", "an ml call needs a seq, a call name and an args array", ctx.scrub);
    // The run id is not authority: it must be the client's own, and a different one gets nothing, not even whether it exists.
    if ((req.run ?? null) !== ctx.run) return fail(seq, "Refused", "this client cannot call ml for that run", ctx.scrub);
    const name = req.call;
    if (!Object.prototype.hasOwnProperty.call(ctx.members, name)) {
        const have = Object.keys(ctx.members).filter((m) => !ctx.members[m].unlisted);
        return fail(seq, "Absent", `ml.${name} is not available here${have.length ? `: this code has ml.${have.join(", ml.")}` : ""}`, ctx.scrub);
    }
    // THE ARGUMENTS' COPY IS WORK THE BUDGET MUST SEE (ML_WIRE.md, "One budget a cell"): charged once, before the copy,
    // on their size as measured here, so a loop of large calls is stopped like a loop of large reads. No arguments, no charge.
    if (ctx.argsMeter) {
        const size = wireSize(req.args, ctx.argsMeter.room());
        if (size > 0) try { ctx.argsMeter.charge(size); } catch (e) { return fail(seq, (e as WireError).code ?? "Failed", (e as Error).message, ctx.scrub); }
    }
    let args: unknown[];
    // ARGS ARRIVE IN WIRE FORM (the facade's `_out`): tag-shaped data is wrapped as `{ "$": … }`, bytes as
    // `{ "$bytes": … }`. Copy them as data, then unwrap the one wrap level so the member sees the data the
    // cell meant. A `$secret` key is a HANDLE, never data, everywhere but the one dict an outermost wrap holds
    // (`handlesIn`); it is looked for before the unwrap, since after it the two are the same shape (ML_WIRE.md).
    let wireArgs: unknown[];
    try { wireArgs = toWire(req.args, 0, new Set(), false) as unknown[]; args = fromWire(wireArgs) as unknown[]; } catch (e) { return fail(seq, "BadRequest", `ml.${name}: ${(e as Error).message}`, ctx.scrub); }
    const handles = handlesIn(wireArgs);
    if (handles.length) {
        // THE SECRET'S NAME IS NEVER ITS AUTHORITY (ML_WIRE.md): resolve each against the run's own grants at
        // the sink and judge the use here. No member consumes a secret yet, so a handle that reaches this
        // check is refused rather than silently granted — the same `Denied` a name the run holds no grant
        // for would get. When a sink exists, this becomes `resolveSecret(run, name)` at that member.
        const names = [...new Set(handles.map((h) => h.$secret).filter((n): n is string => typeof n === "string"))];
        return fail(seq, "SecretHandle", `ml.${name}: a secret handle is never read as a value; pass it to a call that uses it${names.length ? ` (${names.join(", ")})` : ""}`, ctx.scrub);
    }
    ctx.onCall?.(name);
    const member = ctx.members[name];
    if (member.wireArgs) args = wireArgs;
    const site = sentSiteOf(req.site);
    if (!member.gate) return answerOf(seq, name, member, args, ctx.scrub, ctx.fake, site);
    let decision: WireGateDecision;
    try { decision = await member.gate(args); } catch (e) { return fail(seq, "Denied", `ml.${name}: ${(e as Error)?.message || String(e)}`, ctx.scrub); }
    if ("allow" in decision) return answerOf(seq, name, member, args, ctx.scrub, ctx.fake, site);
    if ("deny" in decision) return fail(seq, "Denied", `ml.${name}: ${decision.deny}`, ctx.scrub);
    // The call waits on the person; the client suspends on it, and the answer follows when they decide. A card unanswered
    // past the cap fails the call, and an approval that lands after the client closed (the cell ended, the worker
    // restarted it) runs nothing: the member runs only for a client still there to receive it.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timedOut = new Promise<"timeout">((r) => { timer = setTimeout(() => r("timeout"), ctx.askTimeoutMs ?? ASK_TIMEOUT_MS); });
    void Promise.race([decision.decided, timedOut]).then(
        (ok) => ok === "timeout" ? fail(seq, "Denied", `ml.${name}: the card went unanswered`, ctx.scrub)
            : !ctx.isOpen() ? null
            : ok ? answerOf(seq, name, member, args, ctx.scrub, ctx.fake, site) : fail(seq, "Denied", `ml.${name}: the person declined`, ctx.scrub),
        (e) => fail(seq, "Denied", `ml.${name}: ${(e as Error)?.message || String(e)}`, ctx.scrub),
    ).then((a) => { clearTimeout(timer); if (a && ctx.isOpen()) ctx.later(a); });
    return { seq, ask: { card: decision.ask } };
}

/** Where a client's calls come from, as the browser reports the sender. `offscreen`: the extension's offscreen document
 *  (the Pyodide host). The only kind this round: an isolated world keeps its own channel (iso-channel.ts) until it
 *  becomes a wire client, and that kind arrives with every fact (tab, frame 0, document, world) REQUIRED, since a client
 *  opened without one would match any document on the tab. */
export type WireFrom = { kind: "offscreen" };

/** A call from a detached task's code: the task the worker marked its client with ({@link markWireTask}), and when the
 *  call reached the worker (epoch ms, the worker's clock). */
export type CallTask = { id: string; arrivedAt: number };

/** One open client: who may speak for it, the run it is for, its realm, and the page its `config()` describes. */
export interface WireClient {
    from: WireFrom;
    run: string | null;
    realm: WireRealm;
    tabUrl: () => string;
    /** The language of the code, for a refusal that suggests some. Absent: Python. */
    lang?: "js";
    /** The running step that started the code, as the opener knew it: where a nested ask for one of its calls is shown
     *  (docs/spec/ML_WIRE.md, "the step an ask rides is a fact of the handle, never of the message"). Absent: code no
     *  step started, which can raise no ask. */
    step?: { seq: number; local: { step: number; seq: number } };
    /** The abort of the turn that started its code (sw-call-dispatch.ts `clientTurnStopped`). Absent: found by its step. */
    turn?: AbortSignal;
    /** What the python_exec call its code came from was approved for (sw-ml-table.ts), set by the worker at the open and
     *  never by a message. Absent: a call that needs an approval has none. */
    grant?: import("./worker-tools").PyGrant;
    /** The evaluation steps its code's calls may still spend, all of them together (docs/spec/ML_WIRE.md, "One budget a
     *  cell"). Each call alone is already bounded; this is what bounds a loop of them. */
    budget: { left: number };
    /** How many calls its code made of each member, for the cell's recorded facts (CELL_FACTS.md). Never read by a decision. */
    calls: Map<string, number>;
    /** A page-started cell's tables, read by the page before it ran and checked by the worker (sw-ml-table.ts), by
     *  `hoistKey`. Absent for a run's cell, which reads at call time. */
    tables?: ReadonlyMap<string, import("../python/table-answer").HoistedAnswer>;
    /** When the code's realm kills it, and its whole limit: a nested ask from it ends before then (sw-asks.ts). Absent:
     *  nothing kills it on a clock the worker knows. */
    deadline?: { at: number; limitMs: number };
    /** Whether {@link anchorDeadline} has moved `deadline` to the cell's start: it moves once. */
    anchored?: boolean;
    /** The detached task its code now runs as, set by the worker at the detach ({@link markWireTask}) and never by a
     *  message: a nested ask from a marked client is that task's ask (sw-asks.ts `AskRequest.task`), not its step's. The
     *  client is one cell's and closes when the cell returns, so the mark ends with it. */
    task?: string;
    /** Its code as a waiter on the run's tasks (`ml.tasks`, sw-ml-tasks.ts), for code whose opener settles what it read
     *  when it ends ({@link wireCell}). Absent: the client has no `ml.tasks`. Its signal aborts when the client closes, when
     *  its turn is stopped while it is attached, and when the task it became is ended ({@link endWireTask}). */
    cell?: CodeCell;
    /** What aborts {@link cell}'s signal. */
    ended?: AbortController;
    /** Where read-only code's `ml.vars` changes wait. Its opener applies or forgets them when the code ends, so only an
     *  opener that does gives one; read-only code without it has no `ml.vars`. Approved code writes at once and needs none. */
    vars?: import("./sw-ml-vars").VarsBuffer;
    /** The opener's record of page tool answers cut before the code received them: written by the call, read by the opener
     *  once the cell has ended. Never read by a decision. */
    cuts?: import("./page-tool-text").AnswerCuts;
    /** The compiles of the step that started the code (sw-ml-view.ts), set by the opener and never by a message. Absent:
     *  the client has no `ml.view.compile`. */
    views?: import("./sw-ml-view").WireViews;
    /** Where its code is stopped, as its runtime last said ({@link noteStop}): display only, never read by a decision.
     *  Null: running, or it could not tell. Absent: a runtime that does not say. */
    stopped?: AskSite | null;
}

const clients = new Map<string, WireClient>();   // state: plumbing — one in-flight cell each

/**
 * The key a client's fakes are derived under: its run's session, or `page:<handle>` for a client with no run, a
 * namespace no session hash takes, so a page's fakes are its own (ruling 133, "The fake").
 * @param client the client
 * @param handle its handle
 * @returns the key
 */
export function fakeKeyOf(client: Pick<WireClient, "run">, handle: string): string {
    return client.run ?? `page:${handle}`;
}

/** The open client a handle names, or undefined: unknown, or closed when its code finished. */
export const wireClient = (handle: string): WireClient | undefined => clients.get(handle);

/**
 * Where the cell of one step is stopped, as its runtime last said. It goes with the cell's client.
 * @param run the run
 * @param seq the step's OFFSET seq, which a detached cell keeps
 * @returns the span, not yet held to the code; null when running or unknown; undefined when no open cell of the step said
 */
export function stopOf(run: string, seq: number): AskSite | null | undefined {
    for (const c of clients.values()) if (c.run === run && c.step?.seq === seq && c.stopped !== undefined) return c.stopped;
    return undefined;
}

/**
 * Open a client for code the worker is about to start, and get the handle its calls must carry.
 * @param c where its calls will come from, the run it is for (null: none), its realm, its tab's URL now, the running
 *   step that started it (kept only with a run), and a page-started cell's hoisted tables (kept only without one).
 *   `waits`: the opener settles the task results its code read once it ends (`cellEnded`), so a run's code has `ml.tasks`.
 *   It starts with a whole {@link STEP_BUDGET}.
 * @returns the handle, and `close` to call when the code has finished: later calls on the handle are refused
 */
export function openWireClient(c: { from: WireFrom; run: string | null; realm: WireRealm; tabUrl?: () => string; lang?: "js"; step?: WireClient["step"]; turn?: AbortSignal; grant?: WireClient["grant"]; tables?: WireClient["tables"]; deadline?: WireClient["deadline"]; cuts?: WireClient["cuts"]; views?: import("../readonly-exec/policy").SurveyViewHost; waits?: boolean; vars?: WireClient["vars"] }): { handle: string; close: () => void; calls: () => { member: string; calls: number }[] } {
    const handle = `mlw-${crypto.randomUUID()}`;
    const calls = new Map<string, number>();
    const ended = c.run && c.waits ? new AbortController() : undefined;
    clients.set(handle, { from: c.from, run: c.run, realm: c.realm, tabUrl: c.tabUrl ?? (() => ""), ...(c.lang ? { lang: c.lang } : {}), ...(c.run && c.step ? { step: { seq: c.step.seq, local: { ...c.step.local } } } : {}), ...(c.run && c.turn ? { turn: c.turn } : {}), ...(c.run && c.grant ? { grant: c.grant } : {}), budget: { left: STEP_BUDGET }, calls, ...(c.cuts ? { cuts: c.cuts } : {}), ...(c.run && c.vars ? { vars: c.vars } : {}), ...(c.run && c.views ? { views: { host: c.views, calls: 0 } } : {}), ...(!c.run && c.tables ? { tables: c.tables } : {}), ...(c.deadline ? { deadline: { ...c.deadline } } : {}), ...(ended ? { ended, cell: { runId: c.run!, key: handle, signal: ended.signal } } : {}) });
    // A Stop ends the waits of a cell still attached; one that detached is its task's to end, as its other calls are.
    const onStop = () => { if (clients.get(handle)?.task === undefined) ended?.abort(); };
    if (ended) { if (c.turn?.aborted) onStop(); else c.turn?.addEventListener("abort", onStop, { once: true }); }
    return { handle, close: () => { clients.delete(handle); c.turn?.removeEventListener("abort", onStop); ended?.abort(); }, calls: () => [...calls].map(([member, n]) => ({ member, calls: n })) };
}

/**
 * Mark an open client as the code of a detached task: its later nested asks are that task's. Called only by the worker's
 * own detach (a leased cell becoming a task, or what a returned cell left running), never for anything a message says.
 * @param handle the client the detached cell's calls carry
 * @param task the task's id, as `detachTask` made it
 * @param was the task it is marked as now, for a detached cell whose work goes on as a second task once it returned
 * @returns whether it was marked: false for an unknown or closed handle, or one marked as anything but `was`
 */
export function markWireTask(handle: string, task: string, was?: string): boolean {
    const c = clients.get(handle);
    if (!c || c.task !== was) return false;
    c.task = task;
    return true;
}

/** An open client's code as a waiter on its run's tasks, which its opener keeps past the close to settle what it read
 *  (sw-tasks.ts `cellDetached`, `cellEnded`); undefined for a client opened without `waits`. */
export const wireCell = (handle: string): CodeCell | undefined => clients.get(handle)?.cell;

/**
 * A task's end was decided: end the waits of the code that runs as it, before its executor's cancel is awaited.
 * @param run the task's run
 * @param task the task
 */
export function endWireTask(run: string, task: string): void {
    for (const c of clients.values()) if (c.run === run && c.task === task) c.ended?.abort();
}

/**
 * Move an open client's ask deadline from its open to its code's start, once. The worker counts a cell's deadline from
 * when it opens the client, before the sandbox boots, so until the start is known an ask ends early (by up to the start
 * bound) but never late. The offscreen document stamps the start before it sets the kill timer, on the same machine's
 * clock; the deadline becomes the earlier of that stamp and now, plus the limit, so it never passes the kill.
 * @param handle the client the document named
 * @param startedAt the document's stamp of the cell's start, in ms
 * @param now the worker's clock at receipt
 * @returns whether the deadline moved: false for an unknown or closed handle, a client with no deadline, a second start,
 *   or a stamp that is not a finite number
 */
export function anchorDeadline(handle: string, startedAt: unknown, now = Date.now()): boolean {
    const c = clients.get(handle);
    if (!c?.deadline || c.anchored || typeof startedAt !== "number" || !Number.isFinite(startedAt)) return false;
    c.anchored = true;
    c.deadline = { at: Math.min(startedAt, now) + c.deadline.limitMs, limitMs: c.deadline.limitMs };
    return true;
}

/**
 * Push the final answer to a call that answered `ask` first, as `ML_ANSWER`, if its client is still open. A closed
 * client (its code finished, the worker restarted it) is sent nothing: whatever now holds the handle's channel did not
 * ask.
 * @param handle the client
 * @param answer the answer
 * @param send how the push leaves (`chrome.runtime.sendMessage` in the worker)
 * @returns whether it was sent
 */
export function deliverIfOpen(handle: string, answer: MlWireAnswer, send: (m: { type: "ML_ANSWER"; client: string; answer: MlWireAnswer }) => void): boolean {
    if (wireClient(handle) === undefined) return false;
    send({ type: "ML_ANSWER", client: handle, answer });
    return true;
}

/**
 * The pipe limits that charge a client's budget: what each stage reads and makes, at the dialect's rate, and what its
 * searches can cost (regex-cost.ts). A search or a stage's input past what is left throws `OverBudget` before it runs;
 * a stage's output is charged once made, and held to MAX_STRING, checked before building for the stages that grow
 * by more than a constant factor (`sed`, pretty-printed JSON), as the dialect's pipe is. One cell's calls draw on one
 * budget; without it each is bounded alone and a loop of them is not.
 * @param client the client
 * @returns the limits
 */
export function meterOf(client: Pick<WireClient, "budget">): PipeLimits {
    const spend = (n: number): void => {
        if ((client.budget.left -= n) < 0) throw new WireError("OverBudget", `this code's ml calls are over their ${STEP_BUDGET.toLocaleString("en-US")} steps together; read less per call, or read once and work on the value in the cell`);
    };
    return {
        charge: (chars) => spend(Math.ceil(chars / PIPE_CHARS_PER_STEP)), steps: spend, maxChars: MAX_STRING,
        tooLarge: (msg) => { throw new WireError("OverBudget", `${msg}, too much for one call to build`); },
    };
}

/**
 * The client's budget as a call's arguments are charged against it: the same meter and rate as the pipe's, so there is
 * one budget and one price.
 * @param client the client
 * @returns what {@link serveWireCall} charges the arguments' size to
 */
export function argsMeterOf(client: Pick<WireClient, "budget">): WireArgsMeter {
    const limits = meterOf(client);
    return { room: () => Math.max(0, client.budget.left) * PIPE_CHARS_PER_STEP, charge: (chars) => limits.charge!(chars) };
}
