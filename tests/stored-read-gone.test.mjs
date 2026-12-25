// stored-read-gone.test.mjs — a stored table that is gone by the time a cell's `ml.table` reads it (src/offscreen.ts,
// src/python/table-answer.ts): a cell a page started is told one sentence, with nothing of the store's reason; a run the
// worker built and our own surfaces read that reason. The offscreen document is real, over a fake chrome and Worker.
import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";

const listeners = [], workers = [];
let onMlCall = null;   // what the service worker does before it answers the cell's `ml.table` call; a test sets it
class FakeWorker { constructor() { this.posts = []; workers.push(this); } postMessage(m) { this.posts.push(m); } terminate() {} }
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 10_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: async (m) => m?.type === "ML_CALL" ? onMlCall(m) : m?.type === "FILES_SECRET_FORMS" ? { forms: [] } : undefined,
    },
    storage: { session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: () => {} } },
};
await import("../src/offscreen.ts");
const { ValueStore } = await import("../src/pointers/value-store.ts");

const T = { timeout: 10000 };
const SOURCE = "https://source.example/evicted.csv";
const NOT_HELD = "Refused: no run on this page holds that stored table. Re-run the step that made it.";
let n = 0;

/** One `ml.table` call over a stored value, from a cell of `principal`; `gone` evicts the value after the service worker
 *  has judged the call and before this document reads it. Returns what the cell's worker is posted. */
async function readFrom(principal, gone) {
    const k = ++n, put = await new ValueStore({ budgetBytes: () => 1e9 }).put(new Blob([`a\n${k}\n`]), { format: "csv", session: "page:9", source: SOURCE });
    let calls = 0;
    onMlCall = async (m) => {
        calls++;
        if (gone) await new ValueStore({ budgetBytes: () => 1 }).sweep();
        return { seq: m.seq, value: { source: { kind: "pointer", label: "@tool:abc1234" }, data: { kind: "value", key: put.key, label: "@tool:abc1234", columns: ["a"] } } };
    };
    for (const fn of listeners) if (fn({ type: "PY_RUN", code: "pass", principal, hardened: true, wire: { client: `mlw-${k}`, run: null } }, { id: "test" }, () => {}) === true) break;
    const cell = () => workers.flatMap((w) => w.posts.map((p) => [w, p])).find(([, p]) => p.id !== undefined && p.code === "pass" && !p.seen);
    while (!cell()) await new Promise((r) => setImmediate(r));
    const [w, run] = cell();
    run.seen = true;
    w.onmessage({ data: { id: run.id, mlCall: { seq: 1, call: "table", args: ["@tool:abc1234"] } } });
    const answered = () => w.posts.find((p) => p.id === run.id && p.mlAnswer);
    while (!answered()) await new Promise((r) => setImmediate(r));
    assert.equal(calls, 1, "the call was judged once");
    const { mlAnswer } = answered();
    w.onmessage({ data: { id: run.id, ok: true, stdout: "", value: null } });
    return { answer: mlAnswer.answer, text: mlAnswer.buffer ? new TextDecoder().decode(mlAnswer.buffer) : null, own: `a\n${k}\n` };
}

// --- a stored table that went away after the call was judged ---

test("SECURITY (stored tables): a page's cell whose table is gone by the read gets the one sentence, and nothing of the store's reason", T, async () => {
    const got = await readFrom("page:9", true);
    assert.deepEqual(got.answer, { seq: 1, error: { code: "Failed", message: NOT_HELD } });
    assert.equal(got.text, null);
});

test("control: the same cell reads a table that is still there", T, async () => {
    const got = await readFrom("page:9", false);
    assert.equal(got.answer.error, undefined);
    assert.equal(got.text, got.own);
});

test("control: our own surface and a run the worker built still read why the table is gone", T, async () => {
    for (const principal of ["own", "run:r1"]) {
        const { answer } = await readFrom(principal, true);
        assert.match(answer.error.message, /^ml\.table could not read the stored table: the stored value v[0-9a-f]{16} \(https:\/\/source\.example\/evicted\.csv\) was evicted to keep the value store within its storage budget/, principal);
    }
});
