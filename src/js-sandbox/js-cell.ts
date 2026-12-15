// js-cell.ts — run one approved script in a fresh QuickJS runtime under the sandbox's bounds, and throw the runtime away
// (docs/spec/JS_SANDBOX.md, "Where it runs" and "Bounds"). Chrome-free and DOM-free: the dedicated worker calls it, and
// so do the unit rows under node.

import type { QuickJSContext, QuickJSHandle, QuickJSWASMModule } from "quickjs-emscripten-core";
import { JS_BOUND_TEXT, JS_CELL_MS, JS_LOG_CHARS, JS_MEMORY_BYTES, JS_STACK_BYTES } from "./limits";

/** One line the script wrote through `console`. */
export interface CellLog { level: "log" | "warn" | "error"; text: string }

/** Why a cell ended without a value: a bound stopped it, the script threw, its promise could never settle, or the engine
 *  itself failed (`crashed`: the module aborted, and is not used again). */
export type CellStop = "time" | "memory" | "threw" | "pending" | "crashed";

/** How a cell ended. `value` is the script's `return` as plain data (what `JSON` keeps; `undefined` for none).
 *  `broken`: the engine failed while being torn down, so the module that ran it must not run another cell. */
export type CellOutcome = ({ ok: true; value: unknown } | { ok: false; stop: CellStop; message: string })
    & { logs: CellLog[]; droppedLogChars: number; broken: boolean };

/** The bounds one cell runs under; each defaults to the sandbox's constant (limits.ts). `now` is the clock the time bound
 *  reads, injectable for the rows. */
export interface CellOptions { now?: () => number; cellMs?: number; memoryBytes?: number; stackBytes?: number; logChars?: number }

/** What a cell whose promise is still pending once no job is left reads: nothing it awaited can ever answer. */
export const PENDING_TEXT = "The script's promise never settled: nothing it was waiting for can answer.";

/** The script as an async function body, as an exec is on a page: its `return` is the result, a top-level `await` works. */
export const wrapScript = (script: string): string => `(async () => {\n${script}\n})()`;

/**
 * Run `script` in a runtime of its own, made from `mod` and disposed before this returns, so nothing a cell leaves
 * behind can meet the next. The realm has QuickJS's intrinsics and `console`; no `std`, no `os`, no module loader.
 */
export async function runCell(mod: QuickJSWASMModule, script: string, opts: CellOptions = {}): Promise<CellOutcome> {
    const now = opts.now ?? Date.now;
    const deadline = now() + (opts.cellMs ?? JS_CELL_MS);
    const logChars = opts.logChars ?? JS_LOG_CHARS;
    const logs: CellLog[] = [];
    let kept = 0, droppedLogChars = 0;
    const sink = (level: CellLog["level"], text: string): void => {
        if (kept + text.length > logChars) { droppedLogChars += text.length; return; }
        kept += text.length;
        logs.push({ level, text });
    };

    const rt = mod.newRuntime();
    let interrupted = false;
    rt.setMemoryLimit(opts.memoryBytes ?? JS_MEMORY_BYTES);
    rt.setMaxStackSize(opts.stackBytes ?? JS_STACK_BYTES);
    rt.setInterruptHandler(() => (interrupted = interrupted || now() >= deadline));
    const ctx = rt.newContext();
    const held: QuickJSHandle[] = [];
    let ended: { ok: true; value: unknown } | { ok: false; stop: CellStop; message: string };
    try {
        installConsole(ctx, sink);
        const evaluated = ctx.evalCode(wrapScript(script), "cell.js");
        if (evaluated.error) {
            held.push(evaluated.error);
            ended = failure(ctx, evaluated.error, interrupted);
        } else {
            held.push(evaluated.value);
            ended = settle(ctx, evaluated.value, () => interrupted, held);
        }
    } catch (e) {
        // The engine itself failed: a wasm abort is a crash, and the module is not run again; anything else the binding
        // threw (out of memory while building a handle, say) ends the cell, worded by what stopped it.
        ended = hostFailure(e, interrupted);
    }
    let broken = !ended.ok && ended.stop === "crashed";
    if (!broken) try {
        for (const h of held) if (h.alive) h.dispose();
        ctx.dispose();
        rt.dispose();
    } catch {
        // The engine aborted while being torn down: its state was already corrupt (a stack overrun past the build's own,
        // say), so what it reported before is not to be trusted. The cell is a crash.
        broken = true;
        ended = { ok: false, stop: "crashed", message: JS_BOUND_TEXT.crashed };
    }
    return { ...ended, logs, droppedLogChars, broken };
}

/** Run the realm's jobs until none is left or the time bound stops them, then read how the script's promise ended. */
function settle(ctx: QuickJSContext, promise: QuickJSHandle, interrupted: () => boolean, held: QuickJSHandle[]):
    { ok: true; value: unknown } | { ok: false; stop: CellStop; message: string } {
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
