// python-inside-posts.test.mjs — what rides on an inside post, a wheel and an approved library, runs none of its code outside the gate.
// Neither marks the worker as having run outside code (src/python/py-mark.ts), so each condition that makes that true
// has a row here. Self-skips without dist/pyodide or on the stock core.

import { test, before } from "node:test";
import assert from "node:assert";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { startPackages } from "../src/python/python-env.ts";
import { dialectSetup, libraryLoad } from "../src/python/python-dialect-run.ts";
import { sharePackages, SHARED_PACKAGES } from "../src/python/shared-packages.ts";
import { checkWheel, unpackWheel } from "../src/python/pkg-archive.ts";
import { wheel } from "./fixtures/wheel-zip.mjs";

const ROOT = path.resolve(import.meta.dirname, "..");
const PYODIDE_DIR = path.join(ROOT, "dist/pyodide"), DATA = path.join(ROOT, "notebooks/python-dialect/data");
const FILES = Object.fromEntries(fs.readdirSync(DATA).filter((f) => f === "whitelist.json" || /^manifest-.*\.json$/.test(f)).map((f) => [f, fs.readFileSync(path.join(DATA, f), "utf8")]));
const NODES = JSON.parse(FILES["whitelist.json"]).nodes;
const RAN = "/tmp/ml-inside-posts-ran";
let py = null, shared = null, skip = fs.existsSync(path.join(PYODIDE_DIR, "pyodide.mjs")) ? "" : "no dist/pyodide";

before(async () => {
    if (skip) return;
    const { loadPyodide } = await import(path.join(PYODIDE_DIR, "pyodide.mjs"));
    py = await loadPyodide({ indexURL: PYODIDE_DIR, stdout: () => {}, stderr: () => {} });
    if (py.runPython(`import importlib.util; importlib.util.find_spec("_restricted") is None`)) { skip = "the stock core"; return; }
    await startPackages(py, () => { shared = sharePackages(py, String(py.runPython("import site\nsite.getsitepackages()[0]")), false); });
    assert.strictEqual(String(await py.runPythonAsync(dialectSetup(FILES))), "");
}, { timeout: 240000 });

const ran = () => py.FS.analyzePath(RAN).exists;
const modules = () => py.runPython("import sys, json\njson.dumps(sorted(sys.modules))");
/** A cell inside the dialect: `{ value }` or `{ refused }`. */
const cell = (src) => JSON.parse(py.runPython(`import json, restricted
try: _out = {"value": restricted.run_cell(${JSON.stringify(src)}, {}, budget=200000)}
except BaseException as _e: _out = {"refused": type(_e).__name__ + ": " + str(_e)}
json.dumps(_out, default=repr)`));
const NOTE = `open(${JSON.stringify(RAN)}, "w").close()\n`;

// --- a wheel ---

test("a wheel is written to disk and nothing of it runs: no import, no .pth, no module added", async (t) => {
    if (skip) return t.skip(skip);
    const before = modules();
    const good = await unpackWheel(wheel([["wmlnote.py", NOTE], ["wmlnotes/__init__.py", NOTE]], { dist: "wmlnote-1.0.dist-info" }));
    assert.strictEqual(good.ok, true, JSON.stringify(good));
    shared.put(good.files);
    assert.ok(py.FS.analyzePath(`${SHARED_PACKAGES}/wmlnote.py`).exists, "it is there to import");
    // The check a wheel passes before it is approved refuses a .pth; one that were on disk all the same is read by nothing.
    for (const pth of ["evil.pth", "wmlpth/evil.pth"]) {
        const bytes = wheel([["wmlpth/__init__.py", NOTE], [pth, "import wmlnote\n"]], { dist: "wmlpth-1.0.dist-info" });
        const checked = await checkWheel(bytes, "wmlpth-1.0-py3-none-any.whl", new Set());
        assert.strictEqual(checked.ok, false, pth);
        assert.match(JSON.stringify(checked), /\.pth/);
        shared.put((await unpackWheel(bytes)).files);
    }
    assert.strictEqual(modules(), before, "sys.modules is as it was");
    assert.strictEqual(ran(), false);
    assert.match(cell("import wmlnote\nreturn 1").refused, /import 'wmlnote'/);
    assert.deepStrictEqual(cell("import pandas as pd\nreturn len(pd.DataFrame({'a': [1]}))"), { value: 1 });
    assert.strictEqual(ran(), false, "an inside cell cannot import it");
    py.runPython("import wmlnote");
    assert.strictEqual(ran(), true, "the control: imported, it runs");
    py.FS.unlink(RAN);
});

// --- an approved library ---

const load = async (libs) => Object.fromEntries(JSON.parse(await py.runPythonAsync(libraryLoad(
    Object.entries(libs).map(([name, [source, names]]) => ({ name, source, names, sha256: crypto.createHash("sha256").update(source).digest("hex") })),
    NODES, []))).map((r) => [r.name, r.why]));

test("each thing a library's body could leave that is not a gated function or a constant keeps it from loading", async (t) => {
    if (skip) return t.skip(skip);
    const cases = {
        lib_ungated: ["import statistics\nf = statistics.median", ["f"]],
        lib_closure: ["def mk(c):\n    def g():\n        return c\n    return g\nf = mk(1)", ["f"]],
        lib_default: ["def f(x, d=[1]):\n    return d", ["f"]],
        lib_global: ["import pandas\nG = pandas.Series([1])\ndef f():\n    return G", ["f"]],
        lib_iterator: ["G = iter((1, 2))\ndef f():\n    return G", ["f"]],
    };
    const r = await load(cases);
    for (const n of Object.keys(cases)) {
        assert.notStrictEqual(r[n], "", n);
        assert.match(cell(`import ${n}\nreturn ${n}.f()`).refused, new RegExp(`import '${n}'`), n);
    }
    t.diagnostic(JSON.stringify(r));
});

test("a library's function runs with the restriction on when an inside cell calls it, directly and through map", async (t) => {
    if (skip) return t.skip(skip);
    assert.deepStrictEqual(await load({ lib_reads: ["import re\ndef ok(x):\n    return x + 1\ndef out(x):\n    return re.escape(str(x))", ["ok", "out"]] }), { lib_reads: "" });
    assert.deepStrictEqual(cell("import lib_reads\nreturn lib_reads.ok(1)"), { value: 2 });
    for (const code of ["lib_reads.out(4)", "[lib_reads.out(x) for x in [4]]"]) assert.match(cell(`import lib_reads\nreturn ${code}`).refused, /not in dialect: .*escape/, code);
});
