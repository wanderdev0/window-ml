// js-worker.ts — the JS sandbox's dedicated worker: loads the QuickJS-ng engine once from the wasm file shipped beside it
// and runs each approved script in a fresh runtime (docs/spec/JS_SANDBOX.md). Chrome-free. Nothing starts it yet: the
// offscreen document will, for a run with no page (P2).

import variant from "@jitl/quickjs-ng-wasmfile-release-sync";
import { newQuickJSWASMModuleFromVariant, newVariant, type QuickJSWASMModule } from "quickjs-emscripten-core";
import { runCell, type CellOutcome } from "./js-cell";

/** The engine's wasm, as `build.mjs` (`copyQuickjs`) puts it beside this bundle. Nothing is fetched from anywhere else. */
export const JS_WASM_FILE = "quickjs-ng.wasm";

/** A request to the worker: one script, answered by `id`. */
export interface JsCellRequest { id: number; script: string }
/** The worker's answer: the request's `id` and how the cell ended. */
export type JsCellAnswer = { id: number } & CellOutcome;

let engine: Promise<QuickJSWASMModule> | null = null;   // state: cache — the loaded module; reloaded after a broken teardown

/** The engine, loaded on the first cell from the file beside this worker. */
function load(): Promise<QuickJSWASMModule> {
    engine ??= newQuickJSWASMModuleFromVariant(newVariant(variant, { wasmLocation: new URL(JS_WASM_FILE, self.location.href).href }));
    return engine;
}

self.onmessage = async (e: MessageEvent<JsCellRequest>) => {
    const { id, script } = e.data ?? ({} as JsCellRequest);
    if (typeof id !== "number" || typeof script !== "string") return;
    let out: CellOutcome;
    try {
        out = await runCell(await load(), script);
    } catch (err) {
        engine = null;
        out = { ok: false, stop: "threw", message: `The sandbox failed to start: ${(err as Error)?.message ?? String(err)}`, logs: [], droppedLogChars: 0, broken: true };
    }
    if (out.broken) engine = null;
    (self as unknown as Worker).postMessage({ id, ...out } satisfies JsCellAnswer);
};
