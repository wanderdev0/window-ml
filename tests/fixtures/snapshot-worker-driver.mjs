// snapshot-worker-driver.mjs — one real python-worker.ts under a fake `self` and the real Pyodide in Node, driven by a list
// of messages read from a file, for tests/snapshot-worker.test.mjs. One process is one worker: the lockdown is once per
// realm, so a saved worker and the one restored from it are two processes, and the image crosses in a file between them.
// Run: node --import tsx tests/fixtures/snapshot-worker-driver.mjs <steps.json>
//
// A step is a worker message without its id, or one of: `{ save: <path>, ... }` beside `takeImage`, which writes the image
// there, and `{ load: <path>, change? }` beside `restore`, which reads it. `noWait` posts the next step at once. `stop`
// sends a Stop in the worker's own `started` post. The
// answers are printed as one JSON line.

import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";

const DIST = path.resolve(import.meta.dirname, "../../dist");
const on = { message: null, unhandledrejection: null, error: null };
process.on("unhandledRejection", (e) => on.unhandledrejection?.({ reason: e }));

const shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-snap-"));
fs.mkdirSync(path.join(shim, "pyodide"));
const dir = JSON.stringify(path.join(DIST, "pyodide") + "/");
fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
    `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(DIST, "pyodide", "pyodide.mjs")).href)};\n` +
    `export const loadPyodide = (o) => real({ ...o, indexURL: ${dir}, packageBaseUrl: ${dir} });\n`);
const steps = JSON.parse(fs.readFileSync(process.argv[2], "utf8"));
const answers = new Map(), waiting = new Map(), stops = new Set();
const flag = new Int32Array(new SharedArrayBuffer(8));
globalThis.self = Object.assign(Object.create(globalThis), {
    name: "readonly",
    location: { href: pathToFileURL(shim + "/").href },
    postMessage: (m) => {
        if (m.started && stops.delete(m.id)) Atomics.store(flag, 0, 2);
        if (!m.id || m.partial || m.started || m.spending || m.mlCall || m.mlStopped) return;
        answers.set(m.id, m);
        waiting.get(m.id)?.();
    },
    addEventListener: (type, fn) => { if (type in on) on[type] = fn; },
});
const exit = process.exit.bind(process), out = process.stdout.write.bind(process.stdout);
await import("../../src/python/python-worker.ts");

const whole = (b64) => { const b = Buffer.from(b64, "base64"); return b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength); };
const said = [];
let id = 0;
on.message({ data: { interruptBuffer: flag } });
for (const { save, load, change, noWait, stop, ...msg } of steps) {
    const mine = ++id;
    if (stop) stops.add(mine);
    for (const w of [...(msg.wheels ?? []), ...(msg.restore?.wheels ?? [])]) w.bytes = whole(w.bytes);
    if (load) {
        const image = JSON.parse(fs.readFileSync(load + ".json", "utf8")), b = fs.readFileSync(load);
        Object.assign(image, change);
        msg.restore = { ...msg.restore, image, packed: b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) };
    }
    const done = new Promise((r) => waiting.set(mine, r));
    on.message({ data: { id: mine, ...(msg.code !== undefined ? { image: null, hardened: true, run: "r" } : {}), ...msg } });
    said.push(done.then(async () => {
        const a = answers.get(mine);
        if (save && a.saved?.image) {
            fs.writeFileSync(save + ".json", JSON.stringify(a.saved.image));
            fs.writeFileSync(save, new Uint8Array(await a.saved.packed.arrayBuffer()));
            a.saved = { bytes: a.saved.packed.size, heap: a.saved.image.state.heap, notes: a.saved.image.notes, loads: a.saved.image.loads.filter((l) => l.kind !== "package") };
        }
        return a;
    }));
    if (!noWait) await said.at(-1);
}
out(`\nSNAPSHOT-DRIVER ${JSON.stringify(await Promise.all(said))}\n`, () => { fs.rmSync(shim, { recursive: true, force: true }); exit(0); });
