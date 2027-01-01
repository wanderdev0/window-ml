// import-folders-child.mjs — one boot of the real Python worker over a real `/files` mount, in a process of its own, for
// python-import-folders.test.mjs: a worker boots once a process, and that test compares boots.

import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { allocFilesShared } from "../../src/python/files-wire.ts";

// stdin: { seed: { "<path under /files>": text }, steps: [{ cell, inside? } | { look } ] }. A `cell` is posted as a run
// posts it; a `look` is Python run straight on the interpreter between cells, answering a string. stdout's last line:
// { answers, opens: [{ phase, path, cwd }], reads }, `phase` "boot" up to the worker's own `booted`, then the step's index.
const input = JSON.parse(fs.readFileSync(0, "utf8"));
let phase = "boot";
// A worker that never answers (a start-up that failed, say) ends the child with a word instead of holding the test.
setTimeout(() => { process.stderr.write(`no answer in phase ${phase}\n`, () => process.exit(3)); }, 60000);
const say = process.stdout.write.bind(process.stdout);
console.log = console.warn = console.info = () => {};

const DIST = path.resolve(import.meta.dirname, "../../dist/pyodide") + "/";
const shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-imports-"));
fs.mkdirSync(path.join(shim, "pyodide"));
fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
    `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(DIST + "pyodide.mjs").href)};\n` +
    `export const loadPyodide = async (o) => globalThis.__madePy(await real({ ...o, indexURL: ${JSON.stringify(DIST)}, packageBaseUrl: ${JSON.stringify(DIST)} }));\n`);

let py = null, handler = null;
const opens = [], posted = [], replies = new Map();
/** Keep the interpreter, and record every path its file system is asked to open, with the working directory then. */
globalThis.__madePy = (made) => {
    py = made;
    const open = py.FS.open;
    py.FS.open = function (p, ...rest) {
        if (typeof p === "string") opens.push({ phase, path: p, cwd: py.FS.cwd() });
        return open.call(this, p, ...rest);
    };
    return py;
};

const server = new Worker(new URL("./files-server-thread.mjs", import.meta.url), { workerData: { quotaBytes: 64 << 20, session: "s1" } });
const ready = new Promise((r) => server.on("message", (m) => { if (m?.ready) r(); else if (m?.cid) { replies.get(m.cid)(m); replies.delete(m.cid); } }));
let cid = 0;
const ctl = (op, ...args) => new Promise((resolve, reject) => {
    replies.set(++cid, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
    server.postMessage({ ctl: { cid, op, args } });
});
const shared = allocFilesShared();
server.postMessage({ shared });
await ready;
for (const [at, body] of Object.entries(input.seed ?? {})) await ctl("seed", "s1", at, body);

globalThis.self = Object.assign(Object.create(globalThis), {
    name: "readonly",
    location: { href: pathToFileURL(shim + "/").href },
    postMessage: (m, transfer) => {
        if (m?.filesReq || typeof m?.filesAbandon === "number") server.postMessage(m, transfer ?? []);
        else { if (m?.booted) phase = "0"; posted.push(m); }
    },
    addEventListener: (type, fn) => { if (type === "message") handler = fn; },
});
await import("../../src/python/python-worker.ts");
handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
handler({ data: { filesShared: shared, filesHome: "/files/agent" } });
handler({ data: { id: 9999, prewarm: true } });
while (!posted.some((m) => m.booted)) await new Promise((r) => setTimeout(r, 10));

const answers = [];
for (const [i, step] of input.steps.entries()) {
    phase = String(i);
    if (step.look !== undefined) {
        const own = py.toPy({});
        try { answers.push({ look: String(py.runPython(step.look, { globals: own })) }); }
        catch (e) { answers.push({ look: null, error: String(e?.message ?? e).slice(-2000) }); }
        finally { own.destroy(); }
        continue;
    }
    const id = i + 1;
    handler({ data: { id, code: step.cell, image: null, hardened: true, tables: null, run: "rc1", ...(step.inside ? { inside: true, libraries: [] } : {}) } });
    let r;
    while (!(r = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending))) await new Promise((t) => setTimeout(t, 10));
    answers.push({ ok: r.ok, asked: r.notInDialect ?? null, stdout: String(r.stdout ?? "").trim(), error: r.error ?? null });
}
const reads = await ctl("readCalls");
fs.rmSync(shim, { recursive: true, force: true });
say("\n" + JSON.stringify({ answers, opens, reads }) + "\n", () => process.exit(0));
