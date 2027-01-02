// python-stop-glue.test.mjs — a Stop written between the interpreter's read of the interrupt slot and its clearing of it still ends the cell.
//
// The shipped core under Node (`dist/pyodide/`; self-SKIPS without it). The Stop is put in that gap on purpose: the buffer
// the interpreter reads answers 0 and writes the Stop behind that answer, so no row depends on timing. What is not reached
// here is the worker and the offscreen document (python-bench-stop.test.mjs, python-bench-stop-offscreen.test.mjs).
import { test, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { STOP_READ, STOP_READ_KEPT, keepStops } from "../scripts/stop-glue.mjs";

const CORE = path.resolve(import.meta.dirname, "../dist/pyodide");
const GLUE = path.join(CORE, "pyodide.asm.mjs");
const skip = fs.existsSync(GLUE) ? false : "no dist/pyodide — run `npm run fetch-pyodide` and build to enable";
const T = { skip, timeout: 120_000 };

const made = [];
after(() => { for (const d of made) fs.rmSync(d, { recursive: true, force: true }); });

/** A core like the shipped one whose signal check is as the core's authors wrote it. */
function unrepaired() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wml-stop-glue-"));
    made.push(dir);
    for (const f of ["pyodide.mjs", "pyodide.asm.wasm", "python_stdlib.zip", "pyodide-lock.json"]) fs.copyFileSync(path.join(CORE, f), path.join(dir, f));
    fs.writeFileSync(path.join(dir, "pyodide.asm.mjs"), fs.readFileSync(GLUE, "utf8").replace(STOP_READ_KEPT, () => STOP_READ));
    return dir;
}

/** How a loop ends when one Stop is written right after the interpreter's first read of the slot, and what it leaves there. */
async function stopInTheGap(dir) {
    const { loadPyodide } = await import(pathToFileURL(path.join(dir, "pyodide.mjs")).href);
    const py = await loadPyodide({ indexURL: dir + "/" });
    const slot = new Int32Array(1);
    let stops = 0;
    py.setInterruptBuffer({
        get 0() { const was = slot[0]; if (!stops) { stops++; slot[0] = 2; } return was; },
        set 0(v) { slot[0] = v; },
    });
    let end = "ran to its end";
    // Bounded, so an erased Stop is a wrong answer and never a hang.
    try { py.runPython("for _ in range(200_000): pass"); } catch (e) { end = String(e.message).trim().split("\n").at(-1); }
    py.setInterruptBuffer(undefined);
    return { end, stops, left: slot[0] };
}

// --- the file the worker loads ---

test("the core the worker loads holds the repaired signal check and not the original", T, () => {
    const text = fs.readFileSync(GLUE, "utf8");
    assert.equal(text.split(STOP_READ_KEPT).length - 1, 1, "the repaired statement is there once");
    assert.ok(!text.includes(STOP_READ), "the original is not");
});

test("a core whose text does not hold the statement exactly once is refused", () => {
    assert.equal(keepStops(`a();${STOP_READ}b();`, "x.mjs"), `a();${STOP_READ_KEPT}b();`);
    for (const [n, text] of [[0, "a();b();"], [0, STOP_READ_KEPT], [2, STOP_READ + STOP_READ]]) assert.throws(() => keepStops(text, "x.mjs"), new RegExp(`^Error: x\\.mjs: .* ${n} times, not once\\. Run \`npm run fetch-pyodide\``));
});

// --- a Stop in the gap ---

test("a Stop written between the read and the clearing ends the cell", T, async () => {
    assert.deepEqual(await stopInTheGap(CORE), { end: "KeyboardInterrupt", stops: 1, left: 0 });
});

test("control: with the original statement that same Stop is erased and the cell runs on", T, async () => {
    assert.deepEqual(await stopInTheGap(unrepaired()), { end: "ran to its end", stops: 1, left: 0 });
});
