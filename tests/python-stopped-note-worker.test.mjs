// python-stopped-note-worker.test.mjs — what the real Python worker posts about where a cell is stopped, beside its calls
// (python-worker.ts, stopped-note.ts), under real CPython with a fake `self`. The note's own rules are blocked-line.test.mjs.
// Self-skips unless dist/pyodide and the boot's wheels are there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { STOPPED_NOTE_MS } from "../src/python/stopped-note.ts";

const PYODIDE = path.resolve(import.meta.dirname, "../dist/pyodide");
const skip = (() => {
    try {
        const pk = JSON.parse(fs.readFileSync(path.join(PYODIDE, "pyodide-lock.json"), "utf8")).packages ?? {};
        const file = (n) => (pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])?.file_name;
        const missing = PY_PACKAGE_LOADS.filter((n) => !file(n) || !fs.existsSync(path.join(PYODIDE, file(n))));
        return missing.length ? `the boot's wheels are missing: ${missing.join(", ")}` : false;
    } catch { return "no dist/pyodide — run `npm run fetch-pyodide` to enable"; }
})();

let shim = null, handler = null;
const posted = [];
before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-stopped-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(PYODIDE, "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${JSON.stringify(PYODIDE + "/")}, packageBaseUrl: ${JSON.stringify(PYODIDE + "/")} });\n`);
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m) => { posted.push(m); },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
}, { timeout: 180000 });
after(() => { if (shim) fs.rmSync(shim, { recursive: true, force: true }); });

const until = async (what, ms = 60000) => {
    for (const end = Date.now() + ms; Date.now() < end;) { const v = what(); if (v) return v; await new Promise((r) => setTimeout(r, 5)); }
    throw new Error(`nothing within ${ms} ms; posted: ${JSON.stringify(posted).slice(-600)}`);
};

test("a call that goes out while a note is held back has the last word: the older note does not follow it", { skip, timeout: 120000 }, async () => {
    const code = "import asyncio\nt = asyncio.create_task(ml.sh.run(['a']))\nawait asyncio.sleep(0.05)\nawait asyncio.sleep(0.05)\nr = await ml.sh.run(['b'])\nawait t";
    handler({ data: { id: 1, code, image: null, hardened: true, tables: null, wire: true } });
    const calls = () => posted.filter((m) => m.mlCall), answer = (seq) => handler({ data: { mlAnswer: { seq, answer: { seq, value: { code: 0 } } } } });
    const second = await until(() => calls()[1]);
    assert.equal(second.mlCall.site.at.line, 5);
    assert.ok(posted.some((m) => m.mlStopped), "the control: notes went out while the first call waited");
    await new Promise((r) => setTimeout(r, 2 * STOPPED_NOTE_MS));
    assert.deepEqual(posted.slice(posted.indexOf(second) + 1).filter((m) => m.mlStopped), [], "the cell stands still, so nothing is told");
    for (const c of calls()) answer(c.mlCall.seq);
    const done = await until(() => posted.find((m) => m.id === 1 && "ok" in m));
    assert.equal(done.ok, true, done.error);
});
