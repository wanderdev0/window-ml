// python-read-csv-nomount.test.mjs — a file read inside the Python dialect, after an outside cell, in a REAL worker that
// was never given the `/files` mount: the open switch (files-mount.ts) then never ran, so the builtins the inside cell is
// judged by must be the ones from worker start all the same. With the mount: python-read-csv-worker, files-mount-py.

import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";

const CORE = path.resolve(import.meta.dirname, "../dist/pyodide");
const missing = (() => {
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(CORE, "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.filter((n) => { const p = Object.entries(pk).find(([k]) => k.toLowerCase() === n.toLowerCase())?.[1]; return !p || !fs.existsSync(path.join(CORE, p.file_name)); });
    } catch { return ["dist/pyodide"]; }
})();
const T = { skip: missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false, timeout: 120000 };

let shim = null, handler = null, nextId = 1;
const posted = [];
before(async () => {
    if (T.skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-nomount-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(CORE, "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(CORE + "/")}, packageBaseUrl: ${JSON.stringify(CORE + "/")} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly", location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => posted.push(m), addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
}, { timeout: 180000 });
after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

/** Run one cell of the run `r1` and wait for its answer. */
async function cell(code, inside) {
    const id = nextId++;
    handler({ data: { id, code, image: null, hardened: true, tables: null, run: "r1", ...(inside ? { inside: true, libraries: [] } : {}) } });
    for (let i = 0; i < 11000; i++) {
        const m = posted.find((x) => x.id === id && !x.partial && !x.started && !x.booted && !x.spending);
        if (m) return { asked: m.notInDialect ?? null, ok: m.ok, stdout: String(m.stdout ?? "").trim(), error: m.error ?? null };
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

// --- no mount: the read after an outside cell ---

test("with no /files mount, an inside cell after an outside one reads the file it wrote, unasked, and again after a second", T, async () => {
    const READ = `import pandas as pd\nprint(len(pd.read_csv("/files/attached/h1/sales.csv")))`;
    for (const rows of [2, 3]) {
        const w = await cell(`import os\nos.makedirs("/files/attached/h1", exist_ok=True)\nwith open("/files/attached/h1/sales.csv", "w") as f: f.write("a\\n" + "1\\n" * ${rows})`, false);
        assert.deepStrictEqual([w.ok, w.error], [true, null]);
        const r = await cell(READ, true);
        assert.deepStrictEqual([r.asked, r.ok, r.stdout], [null, true, String(rows)], JSON.stringify(r));
    }
});
test("with no /files mount, an outside cell that replaced `open` makes the next inside cell ask, and putting it back ends that", T, async () => {
    assert.strictEqual((await cell("import builtins\nkept_open = builtins.open\nbuiltins.open = lambda *a, **k: 1/0", false)).ok, true);
    assert.match((await cell("1 + 1", true)).asked ?? "", /an earlier cell changed the interpreter's builtins/);
    assert.strictEqual((await cell("builtins.open = kept_open", false)).ok, true);
    const r = await cell("print(1 + 1)", true);
    assert.deepStrictEqual([r.asked, r.stdout], [null, "2"]);
});
