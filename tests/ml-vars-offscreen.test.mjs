// ml-vars-offscreen.test.mjs — the offscreen document's part in a cell's `ml.vars` (src/offscreen.ts over cell-vars.ts): the bytes
// of a table beside a call, what it vouches for, and the lost-changes sentence on the next call and on a held result.

// src/offscreen.ts imported for real under a mocked `chrome` and a fake `Worker`, as in python-lease-offscreen.test.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { IDBFactory, IDBKeyRange } from "fake-indexeddb";
import { tableFromArrays, tableToIPC } from "apache-arrow";

const listeners = [], workers = [], calls = [];
let onCall = () => undefined;
globalThis.indexedDB = new IDBFactory();
globalThis.IDBKeyRange = IDBKeyRange;
class FakeWorker {
    constructor() { this.posts = []; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() {}
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 1000) t.unref(); return t; };
globalThis.chrome = { runtime: {
    id: "test", getURL: (p) => `chrome-extension://test/${p}`, onMessage: { addListener: (fn) => listeners.push(fn) },
    sendMessage: async (m) => m.type === "ML_CALL" ? (calls.push(m), onCall(m)) : m.type === "FILES_SECRET_FORMS" ? { forms: [] } : undefined,
} };
await import("../src/offscreen.ts");
const { ValueStore } = await import("../src/pointers/value-store.ts");
const { VarsStore } = await import("../src/pointers/vars-store.ts");
const { setFilesReader } = await import("../src/python/files-host.ts");
const { WIRE_UNKNOWN_CLIENT } = await import("../src/sw/ml-wire-serve.ts");
const vars = new VarsStore(new ValueStore({ budgetBytes: () => 1e12 }));

const send = (msg) => new Promise((resolve) => { for (const fn of listeners) if (fn(msg, { id: "test" }, resolve) === true) return; });
const until = async (f) => { for (let i = 0; i < 400; i++) { const v = f(); if (v) return v; await new Promise((r) => realSetTimeout(r, 5)); } assert.fail("never"); };
const arrow = () => { const u = tableToIPC(tableFromArrays({ a: [1, 2] }), "stream"); return u.buffer.slice(u.byteOffset, u.byteOffset + u.byteLength); };
let n = 0, seq = 0;

/** A run's cell that has begun, and `ml(call, args, table)`, one call from it to its answer. */
async function begun(inside = true, extra = {}) {
    const run = `r${++n}`, client = `c${n}`, cell = `wpy-${n}`;
    const answer = send({ type: "PY_RUN", code: "x", hardened: true, tables: null, principal: `run:${run}`, wire: { client, run }, valueBudget: 1e9, cell, ...(inside ? { inside: true } : {}), ...extra });
    const [w, post] = await until(() => { for (const x of workers) { const p = x.posts.find((q) => typeof q.id === "number" && q.run === run); if (p) return [x, p]; } });
    w.reply({ id: post.id, started: true });
    const ml = async (call, args, table) => {
        const mine = ++seq;
        w.reply({ id: post.id, mlCall: { seq: mine, call, args, ...(table ? { table } : {}) } });
        return (await until(() => w.posts.find((p) => p.mlAnswer?.seq === mine))).mlAnswer;
    };
    return { run, client, cell, answer, ml, end: (r = { ok: true, value: "1", stdout: "" }) => w.reply({ id: post.id, ...r }) };
}
const landed = async (m) => ({ seq: m.seq, value: null });
const gone = async (m) => ({ seq: m.seq, error: { code: "Refused", message: WIRE_UNKNOWN_CLIENT } });

// --- a table beside a call ---

test("a table's bytes are stored for the run the cell belongs to, and the call names the row outside its arguments", async () => {
    onCall = landed;
    const c = await begun();
    assert.deepEqual((await c.ml("vars.set", ["t", { key: "mine", run: "other" }], arrow())).answer.error, undefined);
    const m = calls.at(-1);
    assert.deepEqual([m.client, m.run, m.args], [c.client, c.run, ["t", { key: "mine", run: "other" }]]);
    assert.ok(m.table.key && m.table.key !== "mine");
    const row = await new ValueStore({ budgetBytes: () => 1e12 }).get(m.table.key);
    assert.deepEqual(row.row.sessions, [c.run]);
    c.end();
});

test("bytes beside any other call are not stored, and a cell's own field never reaches the worker", async () => {
    onCall = landed;
    const c = await begun();
    await c.ml("vars.get", ["t"], arrow());
    assert.equal(calls.at(-1).table, undefined);
    await c.ml("vars.set", ["t", 1], { key: "forged", bytes: 1 });
    assert.equal(calls.at(-1).table, undefined);
    c.end();
});

test("a table's answer reaches the cell as bytes, with its key removed", async () => {
    const c = await begun();
    const key = await vars.stage(c.run, new Blob([arrow()]), "table");
    onCall = async (m) => ({ seq: m.seq, table: { key, name: '"t"' } });
    const a = await c.ml("vars.get", ["t"]);
    assert.deepEqual(a.answer.table, { name: '"t"' });
    assert.ok(a.buffer.byteLength > 0);
    c.end();
});

// --- a worker that restarted under the cell ---

test("the first call after a restart says what was not kept, by either way the restart shows, and the next one does not repeat it", async () => {
    for (const how of [gone, async () => { throw new Error("The message port closed"); }]) {
        onCall = landed;
        const c = await begun();
        await c.ml("vars.set", ["rows", 1]);
        await c.ml("vars.delete", ["old"]);
        onCall = how;
        const a = await c.ml("vars.keys", []);
        assert.deepEqual(a.answer.error, { code: "Failed", message: 'The extension\'s worker restarted while this cell ran, so these changes to ml.vars were not kept: set "rows", delete "old". Run them again.' });
        assert.doesNotMatch((await c.ml("vars.keys", [])).answer.error.message, /were not kept/);
        c.end();
    }
});

test("a result held for a new worker says what was not kept, unless the commit landed or the cell left the dialect", async () => {
    const held = async (r, before = async () => {}) => {
        onCall = landed;
        const c = await begun();
        await c.ml("vars.set", ["rows", 1]);
        await before(c);
        c.end(r);
        await c.answer; await new Promise((r) => realSetTimeout(r, 20));
        return (await send({ type: "PY_RESULT", cell: c.cell })).result;
    };
    assert.match((await held()).varsLine, /not kept: set "rows"\. Run them again\./);
    assert.equal((await held({ ok: false, stdout: "", notInDialect: "import 'os'" })).varsLine, undefined);
    assert.equal((await held(undefined, async (c) => vars.applyOps(c.run, [{ op: "set", name: "rows", key: await vars.stage(c.run, new Blob(["1"]), "json"), kind: "json" }], c.client))).varsLine, undefined);
});

// --- a cell that also edits files ---

test("a cell that edits a file and sets a name answers with both, and its held result still knows the name, whichever copies the result went through", async () => {
    const EDITS = { files: [{ path: "agent/a.txt", change: "new", after: 3, model: { added: 1, removed: 0 }, rows: [] }] };
    let closed = 0;
    setFilesReader(() => ({ home: "/files/agent", setSession() {}, dispose() {}, cellOpen: () => "scope", async cellClose() { closed++; return EDITS; } }));
    // The document copies a result once to add the edits, and once more when it takes a returned table's bytes off it.
    for (const [copies, r] of [["one copy", {}], ["two copies", { ipc: arrow() }]]) {
        for (const kept of [false, true]) {
            const at = `${copies}, ${kept ? "changes kept" : "changes lost"}`;
            onCall = landed; closed = 0;
            const c = await begun(true, { edits: true });
            await c.ml("vars.set", ["rows", 1]);
            if (kept) await vars.applyOps(c.run, [{ op: "set", name: "rows", key: await vars.stage(c.run, new Blob(["1"]), "json"), kind: "json" }], c.client);
            c.end({ ok: true, value: "1", stdout: "out", ...r });
            const { valueKey, ...told } = await c.answer;
            assert.deepEqual(told, { ok: true, value: "1", stdout: "out", edits: EDITS }, at);
            assert.equal(typeof valueKey, r.ipc ? "string" : "undefined", at);
            assert.equal(closed, 1, `${at}: the edits were closed once`);
            await new Promise((r) => realSetTimeout(r, 20));
            const held = (await send({ type: "PY_RESULT", cell: c.cell })).result;
            assert.deepEqual(held.edits, EDITS, at);
            if (kept) assert.equal(held.varsLine, undefined, at);
            else assert.match(held.varsLine, /not kept: set "rows"\. Run them again\./, at);
            assert.equal((await send({ type: "PY_RESULT", cell: c.cell })).result ?? null, null, `${at}: told once`);
        }
    }
});
