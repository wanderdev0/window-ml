// offscreen-files-manage.test.mjs — what the offscreen document (src/offscreen.ts) gives the person's delete and rename: the
// name a change is told by, masked as a listing masks it, the session's commit reported to the worker, and the mark a
// Download's range carries when the mask changed it. The document is imported for real under a mocked `chrome`, over
// fake-indexeddb; the change itself is tests/files-manage-serve.test.mjs's, the range server tests/files-read.test.mjs's.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const SECRET = "hunter2hunter2";
const listeners = [];
const sentToWorker = [];
globalThis.Worker = class { postMessage() {} terminate() {} };
// The idle reap arms a clock of minutes; a live timer would hold this process open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => {
            sentToWorker.push(m);
            if (m?.type === "FILES_SECRET_FORMS") return Promise.resolve({ forms: [{ find: SECRET, put: "[secret:K]", fake: "RDCTvalue00001" }] });
            if (m?.type === "FILES_HIDE_LIST") return Promise.resolve({ entries: [] });
            if (m?.type === "FILES_ATTACHED") return Promise.resolve({ files: [] });
            if (m?.type === "FILES_QUOTA") return Promise.resolve({ bytes: 12 * 1024 * 1024 });
            return Promise.resolve(undefined);
        },
    },
    storage: { session: { get: async () => ({}), set: async () => {} }, onChanged: { addListener: () => {} } },
};
const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
globalThis.indexedDB = new IDBFactory();
await import("../src/offscreen.ts");
const { AgentFiles } = await import("../src/session/agent-files.ts");
const { personChangeWords } = await import("../src/sw/sw-files-manage.ts");

const T = { timeout: 10000 };
const send = (msg) => new Promise((resolve) => {
    for (const fn of listeners) { if (fn(msg, { id: "test" }, resolve) === true) return; }
    resolve(undefined);
});
const store = new AgentFiles({ idb: globalThis.indexedDB });
const seed = (session, path) => store.commit(session, [{ op: "put", path, data: new Blob(["x"]) }], { hidden: () => false });
const commitsOf = (session) => sentToWorker.filter((m) => m?.type === "FILES_COMMITTED" && m.session === session).length;

// --- the names a change is told by ---

test("a stored name holding a secret's value reaches the turn's line masked, for a delete and for both ends of a rename", T, async () => {
    await seed("s1", `k-${SECRET}.txt`);
    await seed("s1", `from-${SECRET}.txt`);
    const gone = await send({ type: "FILES_DELETE", session: "s1", path: `agent/k-${SECRET}.txt` });
    assert.deepEqual(gone.told, { change: "delete", path: "agent/k-[secret:K].txt", folder: false });
    const moved = await send({ type: "FILES_RENAME", session: "s1", from: `agent/from-${SECRET}.txt`, to: `agent/to-${SECRET}.txt` });
    assert.deepEqual(moved.told, { change: "rename", from: "agent/from-[secret:K].txt", to: "agent/to-[secret:K].txt" });
    for (const r of [gone, moved]) assert.ok(!personChangeWords(r.told).includes(SECRET));
});

// --- the commit a change is ---

test("a person's delete and a person's rename each report the session's commit to the worker", T, async () => {
    await seed("s2", "a.txt");
    assert.ok("ok" in await send({ type: "FILES_RENAME", session: "s2", from: "agent/a.txt", to: "agent/b.txt" }));
    assert.equal(commitsOf("s2"), 1, "after the rename");
    assert.ok("ok" in await send({ type: "FILES_DELETE", session: "s2", path: "agent/b.txt" }));
    assert.equal(commitsOf("s2"), 2, "after the delete");
});

// --- the mark on a Download's range ---

test("a Download's range of a file holding a secret's value says it was masked, and another file's says nothing", T, async () => {
    const put = (path, text) => store.commit("s3", [{ op: "put", path, data: new Blob([text]) }], { hidden: () => false });
    await put("keys.txt", `key=${SECRET}\n`);
    await put("plain.txt", "key=none\n");
    const read = (path) => send({ type: "FILES_READ", session: "s3", path, offset: 0, length: 512 * 1024 });
    const held = await read("agent/keys.txt");
    assert.equal(held.ok.masked, true);
    assert.equal(Buffer.from(held.ok.base64, "base64").toString(), "key=RDCTvalue00001\n");
    const plain = await read("agent/plain.txt");
    assert.equal(Buffer.from(plain.ok.base64, "base64").toString(), "key=none\n");
    assert.ok(!("masked" in plain.ok));
});
