// python-stored-key.test.mjs — which key a returned table's stored whole has: the offscreen document's own (offscreen.ts `storeReturnedTable`).

// The document is imported for real under a mocked `chrome` and a fake `Worker`, as in python-outside-mark.test.mjs.
import { test, mock } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";

mock.timers.enable({ apis: ["setTimeout"] });

const listeners = [], workers = [];
globalThis.Worker = class {
    constructor() { this.posts = []; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() {}
};
globalThis.chrome = { runtime: {
    id: "test",
    getURL: (p) => `chrome-extension://test/${p}`,
    onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage: () => Promise.resolve(undefined),
} };
await import("../src/offscreen.ts");

/** One cell of a run of its own, answered by its worker with `reply`; what the document sends on. */
async function cell(run, reply, valueBudget = 1e8) {
    const answer = new Promise((resolve) => {
        for (const fn of listeners) if (fn({ type: "PY_RUN", principal: `run:${run}`, code: "df", hardened: true, valueBudget }, { id: "test" }, resolve) === true) return;
        resolve(undefined);
    });
    let w, post;
    for (let i = 0; i < 50 && !post; i++) {
        await new Promise((r) => setImmediate(r));
        for (const x of workers) { const p = x.posts.find((m) => typeof m.id === "number" && "code" in m && !m.answered); if (p) { w = x; post = p; } }
    }
    post.answered = true;
    w.onmessage({ data: { id: post.id, ok: true, value: "text", stdout: "", table: { columns: ["x"], rows: [[1]], rowCount: 300 }, ...reply } });
    return answer;
}

// --- a table names only a stored value its own run holds ---

test("a reply that names a key, with nothing stored, ends with none", async () => {
    const r = await cell("k1", { valueKey: "k" });
    assert.equal(r.value, "text");
    assert.equal(r.valueKey, undefined);
});

test("a stored whole has the document's key, whatever the reply names, and none when it cannot be stored", async () => {
    const ipc = () => new TextEncoder().encode("arrow bytes").buffer;
    const own = await cell("k2", { ipc: ipc() });
    assert.match(own.valueKey, /^\S+$/);
    const named = await cell("k3", { ipc: ipc(), valueKey: "k" });
    assert.match(named.valueKey, /^\S+$/);
    assert.notEqual(named.valueKey, "k");
    assert.equal((await cell("k4", { ipc: ipc(), valueKey: "k" }, 0)).valueKey, undefined, "no budget");
    assert.equal((await cell("k5", { ipc: new TextEncoder().encode("other bytes").buffer, valueKey: "k" }, 1)).valueKey, undefined, "over the budget");
});
