// tests/python-cell-numbers.test.mjs — every `ml` call of a cell goes out as that cell, from whatever turn of the loop its code makes it
// (spend-queue.ts, cell-wire.ts), in the real Python worker under real CPython with a fake `self`. The number is read where
// it leaves: the `id` a posted call carries. Self-skips unless dist/pyodide and the boot's wheels are there.
import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";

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
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-numbers-"));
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

/**
 * Run cells of one session in turn, answering every call as it goes out.
 * @returns each cell's reply, and for each the `argv[0]` and `id` of the calls posted while it ran
 */
let next = 0;
async function cells(...codes) {
    const out = [];
    for (const code of codes) {
        const id = ++next, from = posted.length, answered = new Set();
        handler({ data: { id, code, image: null, hardened: true, tables: null, wire: true, run: "r1" } });
        const done = await until(() => {
            for (const m of posted.slice(from)) if (m.mlCall && !answered.has(m)) {
                answered.add(m);
                const seq = m.mlCall.seq;
                setTimeout(() => handler({ data: { id, mlAnswer: { seq, answer: { seq, value: { code: 0, stdout: m.mlCall.args[0][0] } } } } }), 2);
            }
            return posted.slice(from).find((m) => m.id === id && "ok" in m);
        });
        out.push({ id, done, calls: posted.slice(from).filter((m) => m.mlCall).map((m) => [m.mlCall.args[0][0], m.id]) });
    }
    return out;
}

// --- a cell's calls are its own ---

test("a call from any turn of the loop goes out as its cell", { skip, timeout: 180000 }, async () => {
    const [c] = await cells(`
import asyncio, time
said = []
async def go(w): said.append((await ml.sh.run([w]))["stdout"] == w)
await go("top")
await asyncio.sleep(0); await go("after sleep(0)")
await asyncio.sleep(0.02); await go("after a timer")
time.sleep(0.12); await go("after time.sleep")
async def child(w):
    await asyncio.sleep(0.01); await go(w); await asyncio.sleep(0); await go(w + " again")
await asyncio.gather(*[child(f"gather {i}") for i in range(8)])
async with asyncio.TaskGroup() as g:
    for i in range(3): g.create_task(child(f"group {i}"))
await asyncio.wait_for(child("wait_for"), 5)
loop = asyncio.get_running_loop(); made = []
loop.call_soon(lambda: made.append(asyncio.ensure_future(go("call_soon"))))
loop.call_later(0.01, lambda: made.append(asyncio.ensure_future(go("call_later"))))
t = asyncio.create_task(child("task")); t.add_done_callback(lambda _: made.append(asyncio.ensure_future(go("done callback"))))
await t; await asyncio.sleep(0.05); await asyncio.gather(*made)
import contextvars
await asyncio.create_task(go("empty context"), context=contextvars.Context())
sum(range(3_000_000)); await go("after a long stretch")
[len(said), all(said)]`);
    assert.equal(c.done.ok, true, c.done.error);
    assert.equal(c.calls.length, 35);
    assert.deepEqual(c.calls.filter(([, id]) => id !== c.id), []);
});

test("a function one cell defined makes the calls of the cell that runs it", { skip, timeout: 180000 }, async () => {
    const [a, b] = await cells(`held = ml.sh.run\nasync def f(w): return (await held([w]))["stdout"]\nawait f("first")`, `await f("second")`);
    assert.equal(a.done.ok, true, a.done.error);
    assert.equal(b.done.ok, true, b.done.error);
    assert.deepEqual([...a.calls, ...b.calls], [["first", a.id], ["second", b.id]]);
});
