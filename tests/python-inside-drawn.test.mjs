// python-inside-drawn.test.mjs — an inside cell is never drawn: what the renderer would turn into an image or a formula asks first.
// Self-skips without dist/pyodide or on the stock core.

import { test, before } from "node:test";
import assert from "node:assert";
import fs from "node:fs";
import path from "node:path";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.ts";
import { cellNames, runInsideCell } from "../src/python/python-cell-names.ts";

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE_DIR = path.join(ROOT, "dist/pyodide"), DATA = path.join(ROOT, "notebooks/python-dialect/data");
const FILES = Object.fromEntries(fs.readdirSync(DATA).filter((f) => f === "whitelist.json" || /^manifest-.*\.json$/.test(f)).map((f) => [f, fs.readFileSync(path.join(DATA, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
let py = null, names = null, skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? "" : "no dist/pyodide";

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR, stdout: () => {}, stderr: () => {} });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "the stock core"; return; }
    await startPackages(py);
    names = cellNames(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const approved = (ns, code) => py.runPythonAsync(wrapUserSetup(false, "run") + wrapUserScript(code, "run"), { globals: ns });
/** A run's namespace after `full` ran in it as an approved cell. */
async function after(full) { const ns = py.toPy({}); await approved(ns, full || "1"); return ns; }
const inside = (ns, code) => runInsideCell(py, names, ns, code, NODES, {}, true);

// --- an inside cell is never drawn ---

const DRAWN = {
    "an image": ["from PIL import Image\nv = Image.new('RGB', (1, 1))", "from PIL import Image\nImage.new('RGB', (1, 1))"],
    "a formula": ["import sympy\nv = sympy.Symbol('x') ** 2", "import sympy\nsympy.Symbol('x') ** 2"],
    "a figure": ["import matplotlib.pyplot as plt\nv = plt.figure()\nplt.close(v)", "import matplotlib.pyplot as plt\nplt.figure()"],
};
const drawn = (r) => r.get("_json_render") ?? "";
test("each kind that is drawn asks in an inside cell, made there, left by an earlier cell or in a list, and nothing is drawn", { timeout: 120000 }, async (t) => {
    if (skip) return t.skip(skip);
    for (const [kind, [left, direct]] of Object.entries(DRAWN)) {
        const ns = await after(left);
        for (const code of [direct, "v", "[v]", "x = v\nx"]) {
            const r = await inside(ns, code);
            assert.match(r.refused, /^not in dialect: /, `${kind}: ${code}`);
            assert.strictEqual(drawn(r), "", `${kind}: ${code}`);
        }
        await approved(ns, "v");
        assert.notStrictEqual(ns.get("_json_render") ?? "", "", `the control: approved, ${kind} is drawn`);
    }
});
test("what an inside cell may end in is shown as its value, never drawn", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const PIC = "data:image/png;base64,AAAA";
    for (const [full, code, out] of [
        ["", JSON.stringify(PIC), JSON.stringify(PIC)],
        ["tex = '$x^2$'", "tex", '"$x^2$"'],
        ["tex = '$x^2$'", "[tex]", '["$x^2$"]'],
        ["", "def latex(x): return '$x$'\nlatex(1)", '"$x$"'],
        ["def latex(x): return '$x$'", "latex(1)", '"$x$"'],
        ["import matplotlib.pyplot as plt\nfig = plt.figure()", "y = 1\ny", "1"],
    ]) {
        const r = await inside(await after(full), code);
        assert.deepStrictEqual([r.refused, r.get("_json_result"), drawn(r)], ["", out, ""], code);
    }
});
