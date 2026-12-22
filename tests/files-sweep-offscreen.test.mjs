// files-sweep-offscreen.test.mjs — the offscreen document's answer to the sweep of unheld files (PY_HELD_RUNS,
// src/offscreen.ts): which runs keep a Python worker there, as run ids only, and only to the service worker. The
// document is imported for real under a mocked `chrome` and a fake `Worker`, as python-reap.test.mjs does.
import { test, mock } from "node:test";
import assert from "node:assert/strict";

// The document arms reap timers on each worker; mocked, so none keeps the process alive.
mock.timers.enable({ apis: ["setTimeout", "setInterval"] });

const listeners = [];
class FakeWorker {
    constructor() { this.posts = []; }
    postMessage(m) { this.posts.push(m); }
    terminate() {}
}
globalThis.Worker = FakeWorker;
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: () => Promise.resolve(undefined),
    },
};
await import("../src/offscreen.ts");

/** Send `msg` as `sender`; resolves with the first answer, or undefined when no listener answers. */
const send = (msg, sender = { id: "test" }) => new Promise((resolve) => {
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) return; }
    resolve(undefined);
});
/** Start a principal's worker: a prewarm, whose answer waits on a worker that never replies here, so it is not awaited. */
const spawn = (principal) => { for (const fn of listeners) fn({ type: "PY_PREWARM", principal }, { id: "test" }, () => {}); };
const T = { timeout: 10000 };

// --- run ids only, to the service worker only ---

test("PY_HELD_RUNS answers the run ids of every run: worker, and no other principal", T, async () => {
    for (const principal of ["run:r1", "run:r2", "own", "page:3", "library"]) spawn(principal);
    const r = await send({ type: "PY_HELD_RUNS" });
    assert.deepEqual(r, { runs: ["r1", "r2"] });
});

test("PY_HELD_RUNS from a content script (a message with a tab) or another extension gets no answer", T, async () => {
    spawn("run:r9");
    assert.equal(await send({ type: "PY_HELD_RUNS" }, { id: "test", tab: { id: 4 } }), undefined);
    assert.equal(await send({ type: "PY_HELD_RUNS" }, { id: "another-extension" }), undefined);
    assert.ok((await send({ type: "PY_HELD_RUNS" })).runs.includes("r9"));
});
