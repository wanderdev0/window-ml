// js-worker.ts — the JS sandbox's dedicated worker: loads the QuickJS-ng engine once from the wasm file shipped beside it
// and runs each approved script in a fresh runtime (docs/spec/JS_SANDBOX.md). Chrome-free. The offscreen document starts it
// (js-host.ts) and relays its `ml` calls.

import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { runCell, START_FAILED, type CellOutcome } from "./js-cell";

/** The engine's wasm, as `build.mjs` (`copyQuickjs`) puts it beside this bundle. Nothing is fetched from anywhere else. */
export const JS_WASM_FILE = "quickjs-ng.wasm";

/** A request to the worker: one script, answered by `id`; `wire`: the cell has an `ml` wire (the handle stays in the
 *  offscreen document). */
export interface JsCellRequest { id: number; script: string; wire?: boolean }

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
/** The worker's answer: the request's `id` and how the cell ended. */
export type JsCellAnswer = { id: number } & CellOutcome;

let engine: Promise<QuickJSWASMModule> | null = null;   // state: cache — the loaded module; reloaded after a broken teardown

/** The engine, loaded on the first cell from the file beside this worker. */
function load(): Promise<QuickJSWASMModule> {
    engine ??= newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: new URL(JS_WASM_FILE, self.location.href).href }));
    return engine;
}

self.onmessage = async (e: MessageEvent<JsCellRequest & { mlAnswer?: { seq: number; answer: unknown } }>) => {
    const answer = e.data?.mlAnswer;
    if (answer && typeof e.data.id === "number") {
        const key = `${e.data.id}:${answer.seq}`;
        const resolve = waiting.get(key);
        waiting.delete(key);
        resolve?.(JSON.stringify(answer.answer ?? { seq: answer.seq, error: { code: "Failed", message: "the wire returned no answer" } }));
        return;
    }
    const { id, script } = e.data ?? ({} as JsCellRequest);
    if (typeof id !== "number" || typeof script !== "string") return;
    let out: CellOutcome;
    try {
        out = await runCell(await load(), script, { ml: wireFor(id), onEngine: (state) => post({ id, engine: state }) });
    } catch (err) {
        engine = null;
        console.error("js-worker: the engine did not load", err);   // the worker's own console, never the cell
        out = { ok: false, stop: "threw", message: START_FAILED, logs: [], droppedLogChars: 0, broken: true };
    }
    if (out.broken) engine = null;
    for (const key of [...waiting.keys()]) if (key.startsWith(`${id}:`)) waiting.delete(key);
    post({ id, ...out } satisfies JsCellAnswer);
};
