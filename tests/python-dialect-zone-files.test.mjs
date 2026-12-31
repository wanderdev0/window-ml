// python-dialect-zone-files.test.mjs — a dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks.

import { test, before, after } from "node:test";
import assert from "node:assert";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { pathToFileURL } from "node:url";
import { Worker } from "node:worker_threads";
import { PY_PACKAGE_LOADS } from "../src/python/python-env.ts";
import { allocFilesShared } from "../src/python/files-wire.ts";

const DIST = path.resolve(import.meta.dirname, "../dist");
const PYODIDE = path.join(DIST, "pyodide");
const missing = (() => {
    if (!fs.existsSync(path.join(PYODIDE, "pyodide.mjs"))) return ["dist/pyodide"];
    try {
        if (!fs.readFileSync(path.join(PYODIDE, "python_stdlib.zip")).includes("restricted.py")) return ["the restricted-mode fork core"];
        const pk = JSON.parse(fs.readFileSync(path.join(PYODIDE, "pyodide-lock.json"), "utf8")).packages ?? {};
        return PY_PACKAGE_LOADS.map((n) => pk[n] ?? pk[Object.keys(pk).find((k) => k.toLowerCase() === n.toLowerCase()) ?? ""])
            .map((p, i) => (p?.file_name && fs.existsSync(path.join(PYODIDE, p.file_name)) ? null : PY_PACKAGE_LOADS[i])).filter(Boolean);
    } catch { return ["pyodide-lock.json"]; }
})();
const skip = missing.length ? `run \`npm run build\` with the Pyodide core and wheels in place (missing: ${missing.join(", ")})` : false;
const T = { skip, timeout: 120000 };

const CSV = "region,amount\nnorth,1.5\n";
const zoneText = (name) => `datetime64[ns, dateutil//files/attached/h1/${name}]`;
const ASKS = "not in dialect: astype(dtype=…) takes a zone only as a fixed offset or an Area/Name text, like '+09:00' or 'Asia/Tokyo'";

let shim = null, server = null, handler = null, nextId = 1, cid = 0;
const posted = [], requests = [];
const replies = new Map();

/** Ask the server thread something, only while no cell is running. */
function ctl(op, ...args) {
    const id = ++cid;
    return new Promise((resolve, reject) => {
        replies.set(id, (m) => (m.error ? reject(new Error(m.error)) : resolve(m.value)));
        server.postMessage({ ctl: { cid: id, op, args } });
    });
}

before(async () => {
    if (skip) return;
    shim = fs.mkdtempSync(path.join(os.tmpdir(), "wml-files-"));
    fs.mkdirSync(path.join(shim, "pyodide"));
    const dir = JSON.stringify(PYODIDE + "/");
    fs.writeFileSync(path.join(shim, "pyodide", "pyodide.mjs"),
        `import { loadPyodide as real } from ${JSON.stringify(pathToFileURL(path.join(PYODIDE, "pyodide.mjs")).href)};\n` +
        `export const loadPyodide = (o) => real({ ...o, indexURL: ${dir}, packageBaseUrl: ${dir} });\n`);
    server = new Worker(new URL("./fixtures/files-server-thread.mjs", import.meta.url), { workerData: { quotaBytes: 4 * 1024 * 1024, session: "s1" } });
    server.unref();
    const ready = new Promise((r) => server.on("message", (m) => { if (m?.ready) r(); else if (m?.cid) { replies.get(m.cid)?.(m); replies.delete(m.cid); } }));
    const shared = allocFilesShared();
    server.postMessage({ shared });
    await ready;
    globalThis.self = Object.assign(Object.create(globalThis), {
        name: "readonly",
        location: { href: pathToFileURL(shim + "/").href },
        postMessage: (m, transfer) => {
            if (m?.filesReq) requests.push({ op: m.filesReq.op, args: JSON.stringify(m.filesReq.args) });
            if (m?.filesReq || typeof m?.filesAbandon === "number") server.postMessage(m, transfer ?? []);
            else posted.push(m);
        },
        addEventListener: (type, fn) => { if (type === "message") handler = fn; },
    });
    await import("../src/python/python-worker.ts");
    handler({ data: { interruptBuffer: new Int32Array(new SharedArrayBuffer(4)) } });
    handler({ data: { filesShared: shared, filesHome: "/files/agent" } });
}, { timeout: 180000 });

after(() => {
    server?.terminate();
    if (shim) fs.rmSync(shim, { recursive: true, force: true });
});

/** One inside cell: its answer, and the mount's requests that name `name`. */
async function inside(code, name) {
    const id = nextId++;
    requests.length = 0;
    handler({ data: { id, code, image: null, hardened: true, tables: null, run: "z1", inside: true, libraries: [] } });
    for (let i = 0; i < 12000; i++) {
        const done = posted.find((m) => m.id === id && !m.partial && !m.started && !m.booted && !m.spending);
        if (done) return { asked: done.notInDialect ?? null, ok: done.ok, stdout: String(done.stdout ?? "").trim(), named: requests.filter((r) => r.args.includes(name)) };
        await new Promise((r) => setTimeout(r, 10));
    }
    throw new Error("no answer for cell " + id);
}

// --- control ---

test("control: a read of an attached file runs", T, async () => {
    await ctl("seed", "s1", "attached/h1/control.csv", CSV);
    const r = await inside(`import pandas as pd\nprint(len(pd.read_csv("/files/attached/h1/control.csv")))`, "control.csv");
    assert.deepStrictEqual([r.asked, r.ok, r.stdout], [null, true, "1"], JSON.stringify(r));
    assert.ok(r.named.some((q) => q.op === "open"), JSON.stringify(r));
});

// --- a dtype text may name a zone as a fixed offset or an `Area/Name` text, with a further `/Name` only where the zone data has one; any other asks ---

for (const [which, name, seeded, hidden] of [["ordinary", "plain.bin", true, false], ["hidden", "hidden.bin", true, true], ["missing", "absent.bin", false, false]]) {
    test(`any other asks: ${which}`, T, async () => {
        if (seeded) await ctl("seed", "s1", `attached/h1/${name}`, CSV);
        if (hidden) await ctl("hide", "s1", `attached/h1/${name}`);
        const r = await inside(`import pandas as pd\npd.DataFrame({"a": [1]})["a"].astype(${JSON.stringify(zoneText(name))})`, name);
        assert.strictEqual((r.asked ?? "").replace(/ \(line \d+\)$/, ""), ASKS, JSON.stringify(r));
        assert.deepStrictEqual(r.named, []);
    });
}
