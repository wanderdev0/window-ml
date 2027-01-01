// python-dialect-str-kind.test.mjs — str.endswith has startswith's treatment inside the dialect, form by form.
//
// str.endswith was missing from the list and a bench corpus replay found it (7 cells refused for it alone). The
// enumeration of every type's methods is tests/python-dialect-methods.test.mjs. Self-SKIPS without the fork core in
// dist/pyodide, as python-dialect-inside.test.mjs does.
import { test, before } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import { startPackages } from "../src/python/python-env.ts";
import { wrapUserSetup, wrapUserScript } from "../src/python/python-runtime.ts";
import { dialectSetup } from "../src/python/python-dialect-run.js";

const PYODIDE_DIR = path.resolve(import.meta.dirname, "../dist/pyodide");
const DATA_DIR = path.resolve(import.meta.dirname, "../notebooks/python-dialect/data");
const FILES = Object.fromEntries(["whitelist.json", "manifest-stdlib.json", "manifest-numpy.json", "manifest-pandas.json", "manifest-pil.json"]
    .map((f) => [f, fs.readFileSync(path.join(DATA_DIR, f), "utf8")]));
const WHITELIST = JSON.parse(FILES["whitelist.json"]);
const NODES = WHITELIST.nodes;
const hasPyodide = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs"));

let py = null;
let skip = hasPyodide ? false : "no dist/pyodide — run `npm run fetch-pyodide` to enable";

before(async () => {
    if (!hasPyodide) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "dist/pyodide is the stock core, not the restricted-mode fork"; return; }
    await startPackages(py);
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

/** One cell inside the dialect in a fresh namespace, as the worker runs it: refused, an error, or its value. */
async function inside(code) {
    const ns = py.globals.get("dict")();
    await py.runPythonAsync(wrapUserSetup(false, "run"), { globals: ns });
    await py.runPythonAsync(wrapUserScript(code, "run", { nodes: NODES }), { globals: ns });
    const refused = ns.get("_ml_not_in_dialect");
    if (refused) return { refused: String(refused) };
    const err = ns.get("_err");
    if (err) return { error: String(err) };
    return { value: String(ns.get("_json_result")) };
}

/** The outcome's kind alone, for comparing two forms: "refused", "error" or "value". */
const kind = (r) => Object.keys(r)[0];

// --- str.endswith: startswith's treatment, form by form ---

test("endswith answers as Python does: a suffix, a tuple of them, start and end, and the bench's listing filter", { timeout: 60000 }, async (t) => {
    if (skip) return t.skip(skip);
    const rows = [
        [`"a.csv".endswith(".csv")`, "true"], [`"a.csv".endswith(".txt")`, "false"],
        [`"a.csv".endswith((".txt", ".csv"))`, "true"], [`"a.csv".endswith("a", 0, 1)`, "true"],
        [`[f for f in ["a.csv", "b.txt", "c.csv"] if f.endswith(".csv")]`, `["a.csv", "c.csv"]`],
    ];
    for (const [code, want] of rows) assert.deepStrictEqual(await inside(code), { value: want }, code);
});

/** The forms a cell can reach a str method by: each gives endswith the outcome it gives startswith. */
const FORMS = [
    ["a method call", (m) => `"ab".${m}("b")`],
    ["a tuple argument", (m) => `"ab".${m}(("a", "b"))`],
    ["a bound method kept and called later", (m) => `f = "ab".${m}\nf("b")`],
    ["through the type", (m) => `str.${m}("ab", "b")`],
    ["through getattr", (m) => `getattr("ab", "${m}")("b")`],
    ["* spreading", (m) => `a = ["b"]\n"ab".${m}(*a)`],
    ["** spreading", (m) => `k = {}\n"ab".${m}("b", **k)`],
    ["a non-str argument", (m) => `"ab".${m}(1)`],
    ["a list argument", (m) => `"ab".${m}(["b"])`],
    ["through a value's type", (m) => `type("ab").${m}("ab", "b")`],
    ["on a non-str receiver", (m) => `[1].${m}("b")`],
    ["as a dunder lookup", (m) => `"ab".__class__.${m}`],
];

for (const [label, form] of FORMS) {
    test(`endswith matches startswith inside: ${label}`, { timeout: 60000 }, async (t) => {
        if (skip) return t.skip(skip);
        const s = await inside(form("startswith")), e = await inside(form("endswith"));
        assert.strictEqual(kind(e), kind(s), `startswith ${JSON.stringify(s)}, endswith ${JSON.stringify(e)}`);
    });
}
