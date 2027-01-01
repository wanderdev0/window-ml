// redteam-import-folders-child.mjs — one boot of the real Python worker over a real `/files` mount, in a process of its
// own, for redteam-python-import-folders.test.mjs: a worker boots once a process, and those rows compare boots, stop a
// cell, ask the editor's completion and hand the worker wheels after its start.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { allocFilesShared } from "../../src/python/files-wire.ts";

// stdin: { seed: { "<path under /files>": text | { $b64 } }, server?: "writers", steps: [{ cell, inside?, wheels?, interruptAfterMs? } | { look } | { complete } | { ctl: { op, args? } }] }.
// A `cell` is posted as a run posts it; a `look` is Python run straight on the interpreter between cells; a `complete` is
// the editor's request; a `ctl` is one call on the files server thread (a file change through product code, or reading
// back what it wrote). stdout's last line: { answers, opens: [{ phase, path, cwd }], reads }.
const input = JSON.parse(fs.readFileSync(0, "utf8"));
let phase = "boot";
// The exit timer is on a thread of its own: an endless cell holds this one, and a timer here would never fire. From
// there only a signal ends the process. `at` is the phase as that thread can read it, -1 while booting.
const at = new Int32Array(new SharedArrayBuffer(4)).fill(-1);
new Worker(`const { at, ms } = require("node:worker_threads").workerData;
setTimeout(() => {
    const phase = Atomics.load(at, 0);
    try { require("node:fs").writeSync(2, "no answer in phase " + (phase < 0 ? "boot" : phase) + "\\n"); }
    finally { process.kill(process.pid, "SIGKILL"); }
}, ms);`, { eval: true, workerData: { at, ms: 90000 } }).unref();
/** Name the step the child is at, for the opens it records and for the exit timer. */
function setPhase(i) { phase = String(i); Atomics.store(at, 0, i); }
const say = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.info = () => {};

const DIST = path.resolve(import.meta.dirname, "../../dist/pyodide") + "/";
const shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-rt-imports-"));
fs.mkdirSync(path.join(shim, "pyodide"));
fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
    `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(DIST + "pyodide.mjs").href)};\n` +
    `export const loadPyodide = async (o) => globalThis.__madePy(await real({ ...o, indexURL: ${JSON.stringify(DIST)}, packageBaseUrl: ${JSON.stringify(DIST)} }));\n`);

let py = null, handler = null;
const opens = [], posted = [];
const replies = new Map();
globalThis.__madePy = (made) => {
    py = made;
    const open = py.FS.open;
    py.FS.open = function (p, ...rest) {
        if (typeof p === "string") opens.push({ phase, path: p, cwd: py.FS.cwd() });
        return open.call(this, p, ...rest);
    };
    return py;
};

const SERVER = input.server === "writers" ? "./redteam-import-folders-writers-server.mjs" : "./files-server-thread.mjs";
const server = new Worker(new URL(SERVER, import.meta.url), { workerData: { quotaBytes: 64 << 20, session: "s1" } });
const ready = new Promise((r) => server.on("message", (m) => { if (m?.ready) r(); else if (m?.cid) { replies.get(m.cid)(m); replies.delete(m.cid); } }));
let cid = 0;
const ctl = (op, ...args) => new Promise((resolve, reject) => {
    replies.set(++cid, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
    server.postMessage({ ctl: { cid, op, args } });
});
const shared = allocFilesShared();
server.postMessage({ shared });
await ready;
for (const [at, body] of Object.entries(input.seed ?? {})) {
    const bytes = body && typeof body === "object" && typeof body.$b64 === "string" ? Buffer.from(body.$b64, "base64") : body;
    await ctl("seed", "s1", at, bytes);
}

const flag = new Int32Array(new SharedArrayBuffer(4));
globalThis.self = Object.assign(Object.create(globalThis), {
    name: "readonly",
    location: { href: pathToFileURL(shim + "/").href },
    postMessage: (m, transfer) => {
        if (m?.filesReq || typeof m?.filesAbandon === "number") server.postMessage(m, transfer ?? []);
        else { if (m?.booted) setPhase(0); posted.push(m); }
    },
    addEventListener: (type, fn) => { if (type === "message") handler = fn; },
});
await import("../../src/python/python-worker.ts");
handler({ data: { interruptBuffer: flag } });
handler({ data: { filesShared: shared, filesHome: "/files/agent" } });
handler({ data: { id: 9999, prewarm: true } });
while (!posted.some((m) => m.booted)) await new Promise((r) => setTimeout(r, 10));

/** Wait for the worker's answer to `id` (the final message, not a partial, started mark or spending mark). */
async function answer(id) {
    let r;
    while (!(r = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending))) await new Promise((t) => setTimeout(t, 10));
    return r;
}
const answers = [];
for (const [i, step] of input.steps.entries()) {
    setPhase(i);
    const id = i + 1;
    if (step.ctl) {
        try { answers.push({ ctl: step.ctl.op, value: await ctl(step.ctl.op, ...(step.ctl.args ?? [])) }); }
        catch (e) { answers.push({ ctl: step.ctl.op, error: String(e?.message ?? e) }); }
        continue;
    }
    if (step.look !== undefined) {
        const own = py.toPy({});
        try { answers.push({ look: String(py.runPython(step.look, { globals: own })) }); }
        catch (e) { answers.push({ look: null, error: String(e?.message ?? e).slice(-2000) }); }
        finally { own.destroy(); }
        continue;
    }
    if (step.complete) {
        const { code, line = 1, column = 0 } = step.complete;
        handler({ data: { id, code, image: null, hardened: true, complete: { line, column } } });
        const r = await answer(id);
        answers.push({ ok: r.ok, completions: r.completions ?? null, error: r.error ?? null });
        continue;
    }
    const wheels = (step.wheels ?? []).map((w) => ({ filename: w.filename, sha256: w.sha256, bytes: Buffer.from(w.bytes, "base64") }));
    // A Python cell blocks this thread, so a stop is written from another thread, as the offscreen document's timer does.
    let ticker = null;
    if (step.interruptAfterMs !== undefined) {
        ticker = new Worker(`const { flag, ms } = require("node:worker_threads").workerData; setTimeout(() => Atomics.store(flag, 0, 2), ms);`, { eval: true, workerData: { flag, ms: step.interruptAfterMs } });
    }
    handler({ data: { id, code: step.cell, image: null, hardened: true, tables: null, run: "rc1", ...(wheels.length ? { wheels } : {}), ...(step.inside ? { inside: true, libraries: [] } : {}) } });
    const r = await answer(id);
    await ticker?.terminate();
    Atomics.store(flag, 0, 0);
    answers.push({ ok: r.ok, asked: r.notInDialect ?? null, stdout: String(r.stdout ?? "").trim(), error: r.error ?? null, ...(r.installFailed ? { installFailed: true } : {}) });
}
const reads = await ctl("readCalls");
fs.rmSync(shim, { recursive: true, force: true });
say("\n" + JSON.stringify({ answers, opens, reads }) + "\n", () => process.exit(0));
