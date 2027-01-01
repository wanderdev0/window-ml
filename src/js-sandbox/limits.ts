// limits.ts — the JS sandbox's bounds, and the words the model reads when one is crossed (docs/spec/JS_SANDBOX.md, "Bounds").

/** Running time a cell may spend in the engine, as `PY_TIMEOUT_MS`; time spent waiting on an `ml` call is not counted. */
export const JS_CELL_MS = 15_000;   // state: fixed
/** How long past an interrupt that did not land before the offscreen document ends the worker (enforced there). */
export const JS_KILL_MS = 1_000;   // state: fixed
/** The engine's heap for one cell, as the Python dialect's byte cap. */
export const JS_MEMORY_BYTES = 256 * 1024 * 1024;   // state: fixed
/** The engine's stack for one cell; past it the script sees QuickJS's own `RangeError`. It must stay under the wasm
 *  build's own C stack, or a native recursion (`JSON.stringify` of a deep array, the parser on a deeply nested script)
 *  overruns that stack before QuickJS's check fires and the module aborts. Measured on the 0.32.0 sync build
 *  (tests/js-sandbox.test.mjs, "the stack bound"): 32 KiB held on every deep native path tried; 48 KiB aborted in the
 *  parser, 128 KiB in `JSON.stringify`. */
export const JS_STACK_BYTES = 32 * 1024;   // state: fixed
/** The most console text one cell keeps, in characters, before the rest is counted and dropped. The model's share of it is
 *  cut later to `OUTPUT_CAP.exec`, as an exec's is; this bound only keeps a print loop from filling the worker. */
export const JS_LOG_CHARS = 1 << 20;   // state: fixed
/** How many of a run's cells may be kept after their script settled, for the `ml` calls they left open (each with a runtime
 *  of its own, so each up to `JS_MEMORY_BYTES`). A placeholder with no measurement behind it, and no setting yet. */
export const JS_KEPT_MAX = 2;   // state: fixed

/** What the model reads after a script's value or error when the run already keeps as many cells as it may. */
export const JS_KEPT_TEXT = `Its unfinished calls were cancelled: this run already keeps ${JS_KEPT_MAX} cells running in the background.`;

/** What the model reads when a bound stops a cell. */
export const JS_BOUND_TEXT = {
    time: `The script ran past ${JS_CELL_MS / 1000} s and was stopped.`,
    kill: "The script did not stop when asked and its sandbox was ended.",
    memory: `The script ran out of memory (${JS_MEMORY_BYTES / (1024 * 1024)} MiB) and was stopped.`,
    crashed: "The script's sandbox failed and was restarted; nothing of the script was kept.",
} as const;
