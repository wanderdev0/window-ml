// redteam-import-folders-writers-server.mjs — the `/files` server on a thread of its own whose store the product's own
// writers change: `ml.fs` writes (ml-fs-harness.mjs `fsOver` with writes on) and the files panel's rename or move
// (files-manage-serve.ts `filesManageServer`), served over the real channel (files-wire.ts `serveFiles`) to the Python
// worker on the test's main thread.

import { parentPort, workerData } from "node:worker_threads";

const { serveFiles } = await import("../../src/python/files-wire.ts");
const { fsOver } = await import("../ml-fs-harness.mjs");
const { filesManageServer } = await import("../../src/session/files-manage-serve.ts");

const session = workerData?.session ?? "s1";
const w = fsOver({ agent: true, writes: true, runId: session, quotaBytes: workerData?.quotaBytes ?? 1 << 30 });
const manage = filesManageServer({ open: () => w.reader.openPersonChannel(), shown: async (_s, p) => p });
let channel = null;
let handle = null;

/** What the test may ask between cells: a file seeded as an earlier run left it, a write by `ml.fs`, a panel rename or
 *  move, and a file's bytes read straight from the store. */
const ops = {
    async seed(_session, path, body) { await w.put(session, path, body); return true; },
    async mlfsWrite(path, text) { await w.fs.writeFile(path, text); return true; },
    async rename(from, to) { return await manage.rename(session, from, to); },
    async get(path) { const b = await w.get(session, path); return b ? Buffer.from(b).toString("utf8") : null; },
    readCalls() { return []; },
    dispose() { channel?.dispose(); return true; },
};

parentPort.on("message", async (m) => {
    if (m?.shared) {
        channel = w.reader.openChannel("files");
        channel.setSession(session);
        handle = serveFiles(m.shared, channel).handle;
        parentPort.postMessage({ ready: true });
        return;
    }
    if (m?.ctl) {
        const { cid, op, args } = m.ctl;
        try {
            const value = await ops[op](...args);
            parentPort.postMessage({ cid, value: value instanceof Uint8Array ? Array.from(value) : value });
        } catch (e) { parentPort.postMessage({ cid, error: String(e?.message ?? e) }); }
        return;
    }
    handle?.(m);
});
