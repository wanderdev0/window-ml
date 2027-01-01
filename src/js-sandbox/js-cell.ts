// js-cell.ts — run one approved script in a fresh QuickJS runtime under the sandbox's bounds, keep the runtime while the
// cell has an `ml` call open, and throw it away (docs/spec/JS_SANDBOX.md, "Where it runs" and "Bounds"). Chrome-free and DOM-free: the dedicated worker calls it, and
// so do the unit rows under node.

import type { QuickJSContext, QuickJSDeferredPromise, QuickJSHandle, QuickJSRuntime, QuickJSWASMModule } from "quickjs-emscripten-core";
import { JS_FACADE_SOURCE } from "./js-facade";
import { JS_BOUND_TEXT, JS_CELL_MS, JS_LOG_CHARS, JS_MEMORY_BYTES, JS_STACK_BYTES } from "./limits";

/** One line the script wrote through `console`. */
export interface CellLog { level: "log" | "warn" | "error"; text: string }

/** Why a cell ended without a value: a bound stopped it, the script threw, its promise could never settle, or the engine
 *  itself failed (`crashed`: the module aborted, and is not used again). `cancelled`: {@link CellControl.cancel}. */
export type CellStop = "time" | "memory" | "threw" | "pending" | "crashed" | "cancelled";

/** How a cell ended. `value` is the script's `return` as plain data (what `JSON` keeps; `undefined` for none).
 *  `broken`: the engine failed while being torn down, so the module that ran it must not run another cell. */
export type CellOutcome = ({ ok: true; value: unknown } | { ok: false; stop: CellStop; message: string })
    & { logs: CellLog[]; droppedLogChars: number; broken: boolean; leftCancelled?: true };

/** How what a cell left running ended: every call answered (`answered` after the script settled, `failed` of them with an
 *  error, the first named by its member and code), or what stopped it. `logs` are the lines written since the script settled. */
export type LeftEnd = ({ ok: true; answered: number; failed: number; first?: { member: string; code: string } } | { ok: false; stop: CellStop; message: string })
    & { logs: CellLog[]; droppedLogChars: number; broken: boolean };

/** The handle a cell fills for its caller as it starts. */
export interface CellControl {
    /** End the cell where it waits: its script if that still runs, and everything it left. Nothing of it runs afterwards.
     *  Absent until the cell's runtime is made. */
    cancel?: () => void;
}

/** The bounds one cell runs under; each defaults to the sandbox's constant (limits.ts). `now` is the clock the time bound
 *  reads, injectable for the rows. `ml` is the cell's wire: one request out as JSON text, the FINAL answer back as JSON
 *  text (absent: the script has no `ml`). `onEngine` is told when the engine starts waiting on `ml` answers and when it
 *  runs again, so the offscreen document's kill counts running time only; nothing in the realm can call it. */
export interface CellOptions {
    now?: () => number; cellMs?: number; memoryBytes?: number; stackBytes?: number; logChars?: number;
    ml?: (requestJson: string) => Promise<string>;
    onEngine?: (state: "run" | "wait") => void;
    /** Asked once, when the script has settled with an `ml` call open: whether its runtime may be kept until the last call
     *  has answered. Absent, or false: what it left ends there (`leftCancelled` on the outcome when it was asked). */
    keep?: () => boolean;
    /** Told how what the cell left ended, when it was kept: once, with the runtime gone. Calls that had all answered already end
     *  it at once, which can be before the caller's own `await` of the outcome continues. */
    onLeftEnd?: (end: LeftEnd) => void;
    /** Each line a kept cell writes after its script settled, as it writes it. */
    onLateLine?: (line: CellLog) => void;
    control?: CellControl;
}

/** What a cell whose promise is still pending once no job is left reads: nothing it awaited can ever answer. */
export const PENDING_TEXT = "The script's promise never settled: nothing it was waiting for can answer.";

/** The script as an async function body, as an exec is on a page: its `return` is the result, a top-level `await` works. */
export const wrapScript = (script: string): string => `(async () => {\n${script}\n})()`;

/**
 * Run `script` in a runtime of its own, made from `mod`, so nothing a cell leaves behind can meet the next. The runtime is
 * disposed before this returns, or, when the script settled with an `ml` call open and `opts.keep` allowed it, once the
 * last call has answered and its jobs have run. The realm has QuickJS's intrinsics and `console`; no `std`, no `os`, no
 * module loader.
 * @param mod the engine
 * @param script the approved script
 * @param opts its bounds, its wire, and whether it may be kept
 * @returns how the SCRIPT ended; what it left ends in `opts.onLeftEnd`
 */
export async function runCell(mod: QuickJSWASMModule, script: string, opts: CellOptions = {}): Promise<CellOutcome> {
    const now = opts.now ?? Date.now;
    const cellMs = opts.cellMs ?? JS_CELL_MS;
    // The time bound is on ENGINE time: a wait on an `ml` answer stops the clock (`clock.pause`), so a script that
    // spends a minute awaiting the person still has its 15 s of running time.
    const clock = { spent: 0, from: now() as number | null };
    const engineMs = (): number => clock.spent + (clock.from == null ? 0 : now() - clock.from);
    const logChars = opts.logChars ?? JS_LOG_CHARS;
    let logs: CellLog[] = [];
    let kept = 0, droppedLogChars = 0, settled = false;
    const sink = (level: CellLog["level"], text: string): void => {
        if (kept + text.length > logChars) { droppedLogChars += text.length; return; }
        kept += text.length;
        logs.push({ level, text });
        if (settled) opts.onLateLine?.({ level, text });
    };

    const rt = mod.newRuntime();
    let interrupted = false;
    rt.setMemoryLimit(opts.memoryBytes ?? JS_MEMORY_BYTES);
    rt.setMaxStackSize(opts.stackBytes ?? JS_STACK_BYTES);
    rt.setInterruptHandler(() => (interrupted = interrupted || engineMs() >= cellMs));
    const ctx = rt.newContext();
    ownsEveryJob(rt, ctx);
    const held: QuickJSHandle[] = [];
    const wire: Wire = { open: new Map(), arrived: [], wake: null, deferreds: [], cancelled: false, tally: null };
    if (opts.control) opts.control.cancel = () => { wire.cancelled = true; wire.wake?.(); };
    const pause = (): void => { if (clock.from != null) { clock.spent += now() - clock.from; clock.from = null; } opts.onEngine?.("wait"); };
    const resume = (): void => { opts.onEngine?.("run"); clock.from = now(); };
    /** Throw the runtime away. False when the engine aborted while being torn down: its state was already corrupt (a stack
     *  overrun past the build's own, say), so what it reported before is not to be trusted. */
    const dispose = (): boolean => {
        wire.open.clear();   // an answer that comes after the cell ended is dropped: its deferred is gone below
        try {
            for (const d of wire.deferreds) if (d.alive) d.dispose();
            for (const h of held) if (h.alive) h.dispose();
            ctx.dispose();
            rt.dispose();
            return true;
        } catch { return false; }
    };
    let ended: { ok: true; value: unknown } | { ok: false; stop: CellStop; message: string };
    try {
        installConsole(ctx, sink);
        if (opts.ml) installMl(ctx, opts.ml, wire, held);
        const evaluated = ctx.evalCode(wrapScript(script), "cell.js");
        if (evaluated.error) {
            held.push(evaluated.error);
            ended = failure(ctx, evaluated.error, interrupted);
        } else {
            held.push(evaluated.value);
            ended = await settle(ctx, evaluated.value, () => interrupted, held, wire, pause, resume);
        }
    } catch (e) {
        // The engine itself failed: a wasm abort is a crash, and the module is not run again; anything else the binding
        // threw (out of memory while building a handle, say) ends the cell, worded by what stopped it.
        ended = hostFailure(e, interrupted);
    }
    const open = wire.open.size > 0 || wire.arrived.length > 0;
    // The script settled, by itself: what it still waits for runs on. A cell a bound or a cancel stopped keeps nothing.
    const mayLeave = open && !wire.cancelled && (ended.ok || ended.stop === "threw") && opts.keep !== undefined;
    if (mayLeave && opts.keep!()) {
        const outcome: CellOutcome = { ...ended, logs, droppedLogChars, broken: false };
        logs = [];
        droppedLogChars = 0;
        settled = true;
        wire.tally = { answered: 0, failed: 0 };
        void runLeft(ctx, () => interrupted, wire, pause, resume).then((end) => {
            let broken = !end.ok && end.stop === "crashed";
            if (!broken && !dispose()) { broken = true; end = { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed }; }
            opts.onLeftEnd?.({ ...end, logs, droppedLogChars, broken });
        });
        return outcome;
    }
    let broken = !ended.ok && ended.stop === "crashed";
    if (!broken && !dispose()) {
        // What an engine that aborted in its teardown reported before is not to be trusted. The cell is a crash.
        broken = true;
        ended = { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed };
    }
    return { ...ended, logs, droppedLogChars, broken, ...(mayLeave && !broken ? { leftCancelled: true as const } : {}) };
}

/** Run what a settled script left until no `ml` call is open and no job is queued, a bound stops it, or it is cancelled.
 *  Never rejects. */
async function runLeft(ctx: QuickJSContext, interrupted: () => boolean, wire: Wire, pause: () => void, resume: () => void):
    Promise<{ ok: true; answered: number; failed: number; first?: { member: string; code: string } } | { ok: false; stop: CellStop; message: string }> {
    try {
        const stopped = await pump(ctx, interrupted, wire, pause, resume, () => false);
        pause();
        return stopped ?? { ok: true, ...wire.tally! };
    } catch (e) {
        return hostFailure(e, interrupted());
    }
}

/** The cell's `ml` calls in flight: each seq's deferred promise in the realm with the member it called, the answers that
 *  came back and are not yet handed in, and the wake of a loop waiting for one. `deferreds` are disposed with the cell.
 *  `tally` counts the answers handed in once the script has settled; null before. */
type Wire = { open: Map<number, { d: QuickJSDeferredPromise; text: string }>; arrived: Array<{ seq: number; answer: string }>; wake: (() => void) | null; deferreds: QuickJSDeferredPromise[];
    cancelled: boolean; tally: { answered: number; failed: number; first?: { member: string; code: string } } | null };
let callSeq = 0;   // state: plumbing — the host's own numbering of a worker's calls; the realm's seq rides inside the JSON

/**
 * Name the cell's context as the one every job ran in. The binding (quickjs-emscripten-core 0.32.0, `executePendingJobs`)
 * reads the job's context out of a typed array it made before the job; when the wasm memory grew during the job that array
 * is detached and reads `undefined`, for which the binding makes a second context nobody frees, and the module aborts at
 * teardown. A cell has one context, so `undefined` is that one.
 * @param rt the cell's runtime
 * @param ctx its only context
 */
function ownsEveryJob(rt: QuickJSRuntime, ctx: QuickJSContext): void {
    (rt as unknown as { contextMap: Map<unknown, QuickJSContext> }).contextMap.set(undefined, ctx);
}

/** Put the facade (js-facade.ts) in the realm, bound to `send`: the realm holds `ml`, `MlError` and `MlPointer`, never
 *  `send` itself. */
function installMl(ctx: QuickJSContext, send: (requestJson: string) => Promise<string>, wire: Wire, held: QuickJSHandle[]): void {
    const host = ctx.newFunction("send", (req: QuickJSHandle) => {
        const d = ctx.newPromise();
        wire.deferreds.push(d);
        const key = ++callSeq;
        const text = ctx.typeof(req) === "string" ? ctx.getString(req) : "";
        wire.open.set(key, { d, text });
        const arrive = (answer: string): void => {
            if (!wire.open.has(key)) return;   // the cell ended: nothing to hand it to
            wire.arrived.push({ seq: key, answer });
            wire.wake?.();
        };
        const seqOf = (): unknown => { try { return (JSON.parse(text) as { seq?: unknown })?.seq; } catch { return -1; } };
        send(text).then(arrive, (e: unknown) => arrive(JSON.stringify({ seq: seqOf(), error: { code: "Failed", message: String((e as Error)?.message ?? e) } })));
        return d.handle.dup();
    });
    held.push(host);
    const made = ctx.evalCode(JS_FACADE_SOURCE, "ml-facade.js");
    if (made.error) { held.push(made.error); throw new Error("the ml facade did not compile"); }
    held.push(made.value);
    const parts = ctx.callFunction(made.value, ctx.undefined, host);
    if (parts.error) { held.push(parts.error); throw new Error("the ml facade did not install"); }
    held.push(parts.value);
    for (const [i, name] of (["ml", "MlError", "MlPointer"] as const).entries()) {
        const h = ctx.getProp(parts.value, i);
        held.push(h);
        ctx.setProp(ctx.global, name, h);
    }
}

/** Hand every answer that came back to its deferred promise in the realm. */
function deliver(ctx: QuickJSContext, wire: Wire): void {
    for (const { seq, answer } of wire.arrived.splice(0)) {
        const o = wire.open.get(seq);
        if (!o) continue;
        wire.open.delete(seq);
        if (wire.tally) count(wire.tally, o.text, answer);
        const h = ctx.newString(answer);
        o.d.resolve(h);
        h.dispose();
    }
}

/** A member or a code as the end of a kept cell may name it: the script chose the member, so only a plain dotted name passes. */
const NAMED = /^[A-Za-z][\w.]{0,59}$/;

/** Count one answer a kept cell got, and name the first that was an error by its member and code, never its message. */
function count(tally: NonNullable<Wire["tally"]>, request: string, answer: string): void {
    tally.answered++;
    let code: unknown, member: unknown;
    try {
        const error = (JSON.parse(answer) as { error?: { code?: unknown } } | null)?.error;
        if (!error) return;
        code = error.code;
        member = (JSON.parse(request) as { call?: unknown }).call;
    } catch { /* an answer nobody can read is an error in the realm too */ }
    tally.failed++;
    const name = (v: unknown, other: string): string => (typeof v === "string" && NAMED.test(v) ? v : other);
    tally.first ??= { member: name(member, "a call"), code: name(code, "Failed") };
}

/** Run the realm's jobs until none is left, and while `done` does not hold and an `ml` call is open, wait for an answer
 *  (the engine's clock stopped), hand it in and run again.
 *  @returns what stopped it (the time bound, a cancel), or null */
async function pump(ctx: QuickJSContext, interrupted: () => boolean, wire: Wire, pause: () => void, resume: () => void, done: () => boolean):
    Promise<{ ok: false; stop: CellStop; message: string } | null> {
    for (;;) {
        if (wire.cancelled) return { ok: false, stop: "cancelled", message: "" };
        deliver(ctx, wire);
        for (;;) {
            const jobs = ctx.runtime.executePendingJobs();
            if (jobs.error) {
                // A job that threw rejects the promise it belonged to; only an interrupt ends the loop here.
                jobs.error.dispose();
                if (interrupted()) return { ok: false, stop: "time", message: JS_BOUND_TEXT.time };
                continue;
            }
            if (jobs.value === 0) break;
        }
        if (interrupted()) return { ok: false, stop: "time", message: JS_BOUND_TEXT.time };
        if (done() || (!wire.open.size && !wire.arrived.length)) return null;
        if (!wire.arrived.length) {
            pause();
            await new Promise<void>((r) => { wire.wake = r; });
            wire.wake = null;
            resume();
        }
    }
}

/** Run the realm until the script's promise settles or nothing can settle it; then read how it ended. */
async function settle(ctx: QuickJSContext, promise: QuickJSHandle, interrupted: () => boolean, held: QuickJSHandle[],
    wire: Wire, pause: () => void, resume: () => void):
    Promise<{ ok: true; value: unknown } | { ok: false; stop: CellStop; message: string }> {
    const stopped = await pump(ctx, interrupted, wire, pause, resume, () => {
        const now = ctx.getPromiseState(promise);
        if (now.type === "fulfilled") now.value.dispose(); else if (now.type === "rejected") now.error.dispose();
        return now.type !== "pending";
    });
    if (stopped) return stopped;
    const state = ctx.getPromiseState(promise);
    if (state.type === "pending") return { ok: false, stop: "pending", message: PENDING_TEXT };
    if (state.type === "rejected") { held.push(state.error); return failure(ctx, state.error, interrupted()); }
    held.push(state.value);
    return readResult(ctx, state.value, interrupted, held);
}

/** The script's result as plain data: `JSON.stringify` inside the realm, parsed here. A value `JSON` cannot write (a
 *  cycle, a `BigInt`, a nesting past the stack), or text that is not JSON, ends the cell with one fixed sentence: never an
 *  error's own message, which can quote the value. */
function readResult(ctx: QuickJSContext, h: QuickJSHandle, interrupted: () => boolean, held: QuickJSHandle[]):
    { ok: true; value: unknown } | { ok: false; stop: CellStop; message: string } {
    if (ctx.typeof(h) === "undefined") return { ok: true, value: undefined };
    const json = ctx.getProp(ctx.global, "JSON");
    const stringify = ctx.getProp(json, "stringify");
    held.push(json, stringify);
    const r = ctx.callFunction(stringify, json, h);
    if (r.error) {
        held.push(r.error);
        const f = failure(ctx, r.error, interrupted());
        return f.stop === "threw" ? { ...f, message: UNREADABLE } : f;
    }
    held.push(r.value);
    if (ctx.typeof(r.value) !== "string") return { ok: true, value: undefined };
    try {
        return { ok: true, value: JSON.parse(ctx.getString(r.value)) };
    } catch {
        return { ok: false, stop: "threw", message: UNREADABLE };
    }
}

/** What the model reads for a result that cannot be read as JSON, whatever the reason: one fixed sentence. */
export const UNREADABLE = "The script's result could not be read as JSON.";

/** What the model reads when the engine itself could not load: one fixed sentence, never the loader's error, which can
 *  name a URL or a path. */
export const START_FAILED = "The script's sandbox failed to start; nothing of the script ran.";

/** A failure the binding threw rather than the script: a wasm abort is a crash; otherwise the bound that stopped it. */
function hostFailure(e: unknown, interrupted: boolean): { ok: false; stop: CellStop; message: string } {
    if (e instanceof WebAssembly.RuntimeError) return { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed };
    return interrupted ? { ok: false, stop: "time", message: JS_BOUND_TEXT.time } : { ok: false, stop: "memory", message: JS_BOUND_TEXT.memory };
}

/** What a thrown value ends the cell as: the time bound, the memory bound, or the script's own error as it reads. */
function failure(ctx: QuickJSContext, error: QuickJSHandle, interrupted: boolean): { ok: false; stop: CellStop; message: string } {
    if (interrupted) return { ok: false, stop: "time", message: JS_BOUND_TEXT.time };
    let text: string;
    try {
        const e = ctx.dump(error) as { name?: unknown; message?: unknown } | unknown;
        text = e && typeof e === "object" && "message" in e
            ? `${String((e as { name?: unknown }).name ?? "Error")}: ${String((e as { message?: unknown }).message)}`
            : String(e);
    } catch (e) {
        return hostFailure(e, interrupted);
    }
    if (/^InternalError: out of memory/.test(text)) return { ok: false, stop: "memory", message: JS_BOUND_TEXT.memory };
    return { ok: false, stop: "threw", message: text };
}

/** `console.log`, `warn` and `error`, writing to the cell's lines. Each argument is read as text inside the realm. */
function installConsole(ctx: QuickJSContext, sink: (level: CellLog["level"], text: string) => void): void {
    const con = ctx.newObject();
    for (const level of ["log", "warn", "error"] as const) {
        const fn = ctx.newFunction(level, (...args: QuickJSHandle[]) => {
            sink(level, args.map((a) => argText(ctx, a)).join(" "));
        });
        ctx.setProp(con, level, fn);
        fn.dispose();
    }
    ctx.setProp(ctx.global, "console", con);
    con.dispose();
}

/** One console argument as text: a string as it is, anything else as `JSON` keeps it, else as `String` reads it. */
function argText(ctx: QuickJSContext, h: QuickJSHandle): string {
    if (ctx.typeof(h) === "string") return ctx.getString(h);
    try {
        const v = ctx.dump(h);
        return typeof v === "string" ? v : v === undefined ? "undefined" : JSON.stringify(v) ?? String(v);
    } catch {
        return "[unprintable]";
    }
}
