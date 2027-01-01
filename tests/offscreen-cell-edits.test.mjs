// offscreen-cell-edits.test.mjs — who gets a cell's edit scope from the offscreen document (src/offscreen.ts): a PY_RUN with
// `edits: true` from the service worker opens a scope on the run's `/files` channel at the worker's `started` and carries the
// close's `edits` on the result; the same message from a tab, or with no `edits`, opens none. The document is imported for
// real under a mocked `chrome` and a fake `Worker` (as redteam-python-keep.test.mjs does); the run's channel is a fake that
// records cellOpen and cellClose, since what the real channel closes to is tests/ranged-reader-cell.test.mjs's.
// The offscreen half of the feature is already stubbed in, so these rows are expected to PASS on the stubs: they are
// controls that pin the gate while the store and the channel are built.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { assertUnanswered } from "./offscreen-unanswered.mjs";

const listeners = [];
const workers = [];
class FakeWorker {
    constructor() { this.posts = []; workers.push(this); }
    postMessage(m) { this.posts.push(m); }
    terminate() {}
    reply(data) { this.onmessage({ data }); }
}
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: () => Promise.resolve(undefined),
    },
};
// A crashed document's leftovers: a scope's BEFORE and CELLS rows seeded into the database the document will open at its start.
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
{
    const { AgentFiles } = await import("../src/session/agent-files.ts");
    const seed = new AgentFiles({ idb: globalThis.indexedDB });
    await seed.commit("s", [{ op: "put", path: "a", data: new Blob(["old"]) }], { hidden: () => false });
    await seed.commit("s", [{ op: "put", path: "a", data: new Blob(["new"]) }], { hidden: () => false, scopes: ["dead"] });
}
const rowsIn = async (name) => {
    const db = await new Promise((res, rej) => { const r = globalThis.indexedDB.open("ml-agent-files"); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    try { return await new Promise((res, rej) => { const r = db.transaction(name).objectStore(name).count(); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); }); } finally { db.close(); }
};
const seeded = { before: await rowsIn("before"), cells: await rowsIn("cells") };
await import("../src/offscreen.ts");
const { setFilesReader } = await import("../src/python/files-host.ts");

const SW = { id: "test" };
const TAB = { id: "test", tab: { id: 9, url: "https://evil.example/" } };
const OTHER = { id: "another-extension" };
const EDITS = { files: [{ path: "agent/a.txt", change: "new", after: 3, model: { added: 1, removed: 0 }, rows: [] }] };

/** Every call the run's channel got. */
const calls = { open: 0, close: [], dispose: 0 };
const channel = () => ({
    home: "/files/agent",
    setSession() {},
    dispose() { calls.dispose++; },
    cellOpen() { calls.open++; return `scope${calls.open}`; },
    async cellClose(scope) { calls.close.push(scope); return EDITS; },
});
setFilesReader(() => channel());

const send = (msg, sender) => new Promise((resolve) => {
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) return; }
    resolve(undefined);
});
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };

let n = 0;
/** The message of a run's own cell. */
const ownCell = (run, extra) => ({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client: `mlw-${run}`, run }, ...extra });
/** One cell of a run on its own worker; `started` plays the worker's "the user's code is starting". */
async function cell(extra, sender = SW, { started = true } = {}) {
    const run = `r${++n}`;
    const before = workers.length;
    const answer = send(ownCell(run, extra), sender);
    await settle();
    const w = workers.slice(before).find((x) => x.posts.some((p) => p.code !== undefined)) ?? workers.at(-1);
    const id = w.posts.findLast((p) => p.id !== undefined).id;
    if (started) { w.reply({ id, started: true }); await settle(); }
    w.reply({ id, ok: true, stdout: "" });
    return await answer;
}
const reset = () => { calls.open = 0; calls.close = []; calls.dispose = 0; };

// --- a dead document's rows ---

test("the document's start drops the BEFORE and CELLS rows a crashed document left", async () => {
    assert.ok(seeded.before > 0 && seeded.cells > 0, `the seed left rows: ${JSON.stringify(seeded)}`);
    await settle();
    assert.equal(await rowsIn("before"), 0);
    assert.equal(await rowsIn("cells"), 0);
});

// --- who may arm a scope ---

test("a service-worker PY_RUN with edits:true opens a scope at started and the result carries the close's edits", async () => {
    reset();
    const r = await cell({ edits: true });
    assert.equal(calls.open, 1);
    assert.deepEqual(calls.close, ["scope1"], "closed once, with the scope it opened");
    assert.deepEqual(r.edits, EDITS);
});

test("a service-worker PY_RUN without edits:true opens no scope and carries no edits", async () => {
    reset();
    const r = await cell({});
    assert.equal(calls.open, 0);
    assert.deepEqual(calls.close, []);
    assert.equal(r.edits, undefined);
    assert.equal(r.ok, true);
});

test("a PY_RUN with edits:'true' (not the boolean) opens no scope", async () => {
    reset();
    const r = await cell({ edits: "true" });
    assert.equal(calls.open, 0);
    assert.equal(r.edits, undefined);
});

test("a tab-sent PY_RUN with edits:true opens no scope and its result has no edits", async () => {
    reset();
    await assertUnanswered({ send, workers, msg: ownCell(`r${++n}`, { edits: true }), sender: TAB, what: "a tab's cell" });
    // pin: there is no result for the edits to be missing from; that no scope opened or closed is what can be read
    assert.equal(calls.open, 0);
    assert.deepEqual(calls.close, []);
});

test("a PY_RUN with edits:true from another extension opens no scope", async () => {
    reset();
    await assertUnanswered({ send, workers, msg: ownCell(`r${++n}`, { edits: true }), sender: OTHER, what: "another extension's cell" });
    // pin: there is no result for the edits to be missing from; that no scope opened or closed is what can be read
    assert.equal(calls.open, 0);
    assert.deepEqual(calls.close, []);
});

test("edits:true on a cell that is not its run's own (a principal that is not run:<its run>) opens no scope", async () => {
    reset();
    const run = `r${++n}`;
    const before = workers.length;
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: "own", wire: { client: `mlw-${run}`, run }, edits: true }, SW);
    await settle();
    const w = workers.at(-1);
    assert.ok(workers.length > before);
    const id = w.posts.findLast((p) => p.id !== undefined).id;
    w.reply({ id, started: true }); await settle();
    w.reply({ id, ok: true, stdout: "" });
    const r = await answer;
    assert.equal(calls.open, 0);
    assert.equal(r.edits, undefined);
});

// --- when it opens and what the result keeps ---

test("the scope opens at the worker's started, not at the post: a cell that never starts opens none", async () => {
    reset();
    const r = await cell({ edits: true }, SW, { started: false });
    assert.equal(calls.open, 0);
    assert.equal(r.edits, undefined);
});

test("a cell that fails still closes its scope and carries the edits it made before failing", async () => {
    reset();
    const run = `r${++n}`;
    const before = workers.length;
    const answer = send({ type: "PY_RUN", code: "pass", hardened: true, tables: null, principal: `run:${run}`, wire: { client: `mlw-${run}`, run }, edits: true }, SW);
    await settle();
    const w = workers.at(-1);
    assert.ok(workers.length > before);
    const id = w.posts.findLast((p) => p.id !== undefined).id;
    w.reply({ id, started: true }); await settle();
    w.reply({ id, ok: false, stdout: "", error: "boom" });
    const r = await answer;
    assert.equal(r.ok, false);
    assert.equal(r.error, "boom");
    assert.deepEqual(r.edits, EDITS);
    assert.equal(calls.close.length, 1);
});

// --- what of a worker's answer stops at the document ---

const NAMED = { set: ["a"], gone: [] };
/** One cell of `run` whose worker reports `names`. */
async function namedCell(run, { sender = SW, names = NAMED, principal = `run:${run}`, wire = { client: `mlw-${run}`, run } } = {}) {
    const code = `a = [${++n}]`;
    const answer = send({ type: "PY_RUN", code, hardened: true, tables: null, principal, ...(wire ? { wire } : {}) }, sender);
    await settle();
    const w = workers.findLast((x) => x.posts.some((p) => p.code === code));
    const id = w.posts.findLast((p) => p.code === code).id;
    w.reply({ id, started: true }); await settle();
    w.reply({ id, ok: true, stdout: "out", value: 7, names });
    const r = await answer;
    assert.equal(r.value, 7, "positive control: the answer arrived");
    return r;
}

test("the names a cell set reach the service worker with the place the document gave the cell", async () => {
    const a = await namedCell("names1"), b = await namedCell("names1"), other = await namedCell("names2");
    assert.deepEqual([a.names.set, a.names.gone, a.names.order], [["a"], [], 0]);
    assert.match(a.names.ns, /^[0-9a-f-]{36}$/);
    assert.deepEqual([b.names.ns, b.names.order], [a.names.ns, 1], "the same namespace, the next cell");
    assert.notEqual(other.names.ns, a.names.ns, "another run's namespace");
});

test("a place the sandbox wrote is overwritten, and its other fields are left for the check", async () => {
    const r = await namedCell("names3", { names: { ...NAMED, ns: "00000000-0000-0000-0000-000000000000", order: 99, extra: 1 } });
    assert.notEqual(r.names.ns, "00000000-0000-0000-0000-000000000000");
    assert.equal(r.names.order, 0);
    assert.equal(r.names.extra, 1);
});

test("the names a cell set are handed to no tab, and to no cell of no run", async () => {
    await assertUnanswered({ send, workers, msg: ownCell("names4"), sender: TAB, what: "a content script's cell" });
    // pin: there is no result for the names to be missing from; the run's own next cell is its first, so the refused one took no place
    assert.equal((await namedCell("names4")).names.order, 0);
    assert.equal("names" in await namedCell("names5", { principal: "own", wire: null }), false, "a bench cell");
});

test("a run whose namespace was dropped starts another one, on the same worker", async () => {
    const a = await namedCell("names6");
    const w = workers.findLast((x) => x.posts.some((p) => p.run === "names6"));
    void send({ type: "PY_DELETE_RUN", run: "names6" }, SW);
    await settle();
    for (const p of w.posts.filter((x) => x.deleteRun)) w.reply({ id: p.id, ok: true, stdout: "" });
    const b = await namedCell("names6");
    assert.notEqual(b.names.ns, a.names.ns);
    assert.equal(b.names.order, 0);
});
