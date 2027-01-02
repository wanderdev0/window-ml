// stop-glue.mjs — the one statement the build changes in its copy of Pyodide's core, so a Stop is not erased by the interpreter's own check.

/** What the core's signal check does (`_Py_CheckEmscriptenSignals_Helper`, CPython's Python/emscripten_signal.c): it reads
 *  the interrupt slot, then stores 0 whatever it read. A Stop another thread writes between the two is erased unseen. */
export const STOP_READ = "let result=Module.Py_EmscriptenSignalBuffer[0];Module.Py_EmscriptenSignalBuffer[0]=0;";
/** The same check, storing 0 only over a signal it read. */
export const STOP_READ_KEPT = "let result=Module.Py_EmscriptenSignalBuffer[0];if(result)Module.Py_EmscriptenSignalBuffer[0]=0;";

/**
 * The core's JavaScript with its signal check repaired. Throws unless the statement is there exactly once, so a core
 * whose text changed stops the build instead of shipping unrepaired.
 * @param text the contents of pyodide.asm.mjs
 * @param file where it came from, for the error
 */
export function keepStops(text, file) {
    const found = text.split(STOP_READ).length - 1;
    if (found !== 1) throw new Error(`${file}: the signal check that scripts/stop-glue.mjs changes is there ${found} times, not once. Run \`npm run fetch-pyodide\`; if that changes nothing, the core's text is new and stop-glue.mjs must follow it.`);
    return text.replace(STOP_READ, () => STOP_READ_KEPT);
}
