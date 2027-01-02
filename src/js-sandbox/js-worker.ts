// js-worker.ts — the JS sandbox's dedicated worker: loads the QuickJS-ng engine once from the wasm file shipped beside it
// and runs each approved script in a fresh runtime, keeping the runtimes of cells that left `ml` calls open
// (docs/spec/JS_SANDBOX.md). Chrome-free. The offscreen document starts it (js-host.ts) and relays its `ml` calls.

import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { runCell, START_FAILED, type CellControl, type CellLog, type CellOutcome, type LeftEnd } from "./js-cell";
import { JS_KEPT_MAX } from "./limits";

/** The engine's wasm, as `build.mjs` (`copyQuickjs`) puts it beside this bundle. Nothing is fetched from anywhere else. */
export const JS_WASM_FILE = "quickjs-ng.wasm";

/** A request to the worker: one script, answered by `id`; `wire`: the cell has an `ml` wire (the handle stays in the
 *  offscreen document); `mark`: say when the engine starts on it, because a kept cell may hold the thread first. */
export interface JsCellRequest { id: number; script: string; wire?: boolean; mark?: true }

/** The cell's `ml` calls waiting on their answers, by cell id and the realm's seq. */
const waiting = new Map<string, (answerJson: string) => void>();   // state: plumbing — one in-flight ml call each
const post = (m: unknown): void => (self as unknown as Worker).postMessage(m);

/** The transport for cell `id`: post `{ mlCall }` (the offscreen document stamps it and relays `ML_CALL`), and resolve
 *  with the answer the document posts back as `{ mlAnswer }`. A request the realm wrote unreadably fails here. */
function wireFor(id: number): (requestJson: string) => Promise<string> {
    return (requestJson) => new Promise((resolve) => {
        let req: { seq?: unknown; call?: unknown; args?: unknown };
        try { req = JSON.parse(requestJson); } catch { resolve(JSON.stringify({ seq: -1, error: { code: "Failed", message: "the request was not readable" } })); return; }
        const seq = Number(req?.seq);
        if (!Number.isFinite(seq) || typeof req.call !== "string") { resolve(JSON.stringify({ seq: req?.seq ?? -1, error: { code: "Failed", message: "the request was not readable" } })); return; }
        waiting.set(`${id}:${seq}`, resolve);
        post({ id, mlCall: { seq, call: req.call, args: Array.isArray(req.args) ? req.args : [] } });
    });
}
/** The worker's answer: the request's `id` and how its script ended; `kept`: what it left runs on, and a {@link JsLeftMessage}
 *  with the same `id` follows once that has ended. */
export type JsCellAnswer = { id: number; kept?: true } & CellOutcome;
/** What the worker says of a kept cell after its answer: a line it printed, then how what it left ended. */
export type JsLeftMessage = { id: number; late: CellLog } | { id: number; left: LeftEnd };

/** The cells that run or are kept, by id: how to end one where it waits. `asked`: a cancel came, perhaps before the engine had loaded. */
const live = new Map<number, CellControl & { asked?: true }>();   // state: plumbing — gone with the worker
/** The cells whose script settled and whose runtime is kept. */
const kept = new Set<number>();   // state: plumbing — gone with the worker

/** Forget a cell that is over, with any answer it still waited for. */
function forget(id: number): void {
    live.delete(id);
    kept.delete(id);
    for (const key of [...waiting.keys()]) if (key.startsWith(`${id}:`)) waiting.delete(key);
}

let engine: Promise<QuickJSWASMModule> | null = null;   // state: cache — the loaded module; reloaded after a broken teardown

/** The engine, loaded on the first cell from the file beside this worker. */
function load(): Promise<QuickJSWASMModule> {
    engine ??= newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: new URL(JS_WASM_FILE, self.location.href).href }));
    return engine;
}

self.onmessage = async (e: MessageEvent<JsCellRequest & { mlAnswer?: { seq: number; answer: unknown }; cancel?: true }>) => {
    const answer = e.data?.mlAnswer;
    if (answer && typeof e.data.id === "number") {
        const key = `${e.data.id}:${answer.seq}`;
        const resolve = waiting.get(key);
        waiting.delete(key);
        resolve?.(JSON.stringify(answer.answer ?? { seq: answer.seq, error: { code: "Failed", message: "the wire returned no answer" } }));
        return;
    }
    const { id, script, wire, mark } = e.data ?? ({} as JsCellRequest);
    if (e.data?.cancel === true) { const c = live.get(id); if (c) { c.asked = true; c.cancel?.(); } return; }
    if (typeof id !== "number" || typeof script !== "string") return;
    let out: CellOutcome;
    const control: CellControl & { asked?: true } = {};
    live.set(id, control);
    // What a kept cell says before its own answer went out waits for it, so the host always hears of a kept cell first.
    let isKept = false, answered = false;
    const early: JsLeftMessage[] = [];
    const say = (m: JsLeftMessage): void => { if (answered) post(m); else early.push(m); };
    try {
        const mod = await load();
        if (control.asked) { forget(id); post({ id, ok: false, stop: "cancelled", message: "", logs: [], droppedLogChars: 0, broken: false } satisfies JsCellAnswer); return; }
        if (mark) post({ id, engine: "run" });   // its running time starts here, not while another cell held this thread
        out = await runCell(mod, script, {
            ml: wireFor(id), onEngine: (state) => post({ id, engine: state }), control,
            // A cell with no wire has no call that can be served, so nothing to keep a runtime for.
            ...(wire ? { keep: () => { if (kept.size >= JS_KEPT_MAX) return false; kept.add(id); return (isKept = true); } } : {}),
            onLateLine: (late) => say({ id, late }),
            onLeftEnd: (left) => { if (left.broken) engine = null; forget(id); say({ id, left }); },
        });
    } catch (err) {
        engine = null;
        console.error("js-worker: the engine did not load", err);   // the worker's own console, never the cell
        out = { ok: false, stop: "threw", message: START_FAILED, logs: [], droppedLogChars: 0, broken: true };
    }
    if (out.broken) engine = null;
    if (isKept) {
        answered = true;
        post({ id, ...out, kept: true } satisfies JsCellAnswer);
        for (const m of early.splice(0)) post(m);
        return;
    }
    forget(id);
    post({ id, ...out } satisfies JsCellAnswer);
};
