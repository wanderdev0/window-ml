// offscreen-store-hide.test.mjs — the offscreen document hands the store the hide rule's snapshot (`hiddenAt: filesHide.at`),
// which is the only thing that refuses a commit whose earlier ops move a file onto a hidden path.

import { test } from "node:test";
import assert from "node:assert/strict";
import "fake-indexeddb/auto";

// --- a fake chrome and Worker around the real offscreen document ---

const listeners = [];
let hideEntries = [];   // what FILES_HIDE_LIST answers; a test sets it
class FakeWorker { constructor() { this.posts = []; } postMessage(m) { this.posts.push(m); } terminate() {} }
globalThis.Worker = FakeWorker;
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => {
            if (m?.type === "FILES_SECRET_FORMS") return Promise.resolve({ forms: [] });
            if (m?.type === "FILES_HIDE_LIST") return Promise.resolve({ entries: hideEntries });
            if (m?.type === "FILES_ATTACHED") return Promise.resolve({ files: [] });
            if (m?.type === "FILES_QUOTA") return Promise.resolve({ bytes: 12 * 1024 * 1024 });
            return Promise.resolve(undefined);
        },
    },
    storage: {
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} },
    },
};
await import("../src/offscreen.ts");

const T = { timeout: 10000 };
const SW = { id: "test" };
const send = (msg, sender = SW) => new Promise((resolve) => {
    let handled = false;
    for (const fn of listeners) { if (fn(msg, sender, resolve) === true) { handled = true; break; } }
    if (!handled) resolve(undefined);
});
let keyN = 0;
/** One FS_CALL as the service worker relays it, on the exec `key`. */
const call = (key, session, op, ...args) => send({ type: "FS_CALL", key, session, op, args });
const B64 = Buffer.from("secret").toString("base64");

/** mkdir a, write a/key.txt, rename a to b, all in one transaction; returns the commit's answer. */
async function moveSequence(session) {
    const key = `k${++keyN}`;
    const ok = async (op, ...args) => { const r = await call(key, session, op, ...args); assert.ok(r && "ok" in r, `${op}: ${JSON.stringify(r)}`); return r.ok; };
    const tx = await ok("begin");
    await ok("mkdir", "agent/a", tx);
    const { wfd } = await ok("openWrite", "agent/a/key.txt", "w", tx);
    await ok("write", wfd, 0, B64);
    await ok("closeWrite", wfd);
    await ok("rename", "agent/a", "agent/b", tx);
    return { key, commit: await call(key, session, "commitTx", tx) };
}

// --- a rename in one transaction onto a hidden path: the store refuses what the reader's own check let through ---

test("a folder made, a file put in it and the folder renamed onto a hidden path: EACCES, nothing lands", T, async () => {
    const session = "s-hide";
    hideEntries = [{ id: "h1", effect: "hide", source: "/files/agent/b/key.txt", layer: "session" }];
    const { key, commit } = await moveSequence(session);
    assert.equal(commit.code, "EACCES", JSON.stringify(commit));
    for (const p of ["agent/a", "agent/a/key.txt", "agent/b", "agent/b/key.txt"]) {
        const r = await call(key, session, "stat", p);
        assert.equal(r.code, "ENOENT", `${p}: ${JSON.stringify(r)}`);
    }
});

test("control: the same sequence with nothing hidden commits, and b/key.txt exists", T, async () => {
    const session = "s-open";
    hideEntries = [];
    const { key, commit } = await moveSequence(session);
    assert.deepEqual(commit, { ok: null });
    assert.ok("ok" in await call(key, session, "stat", "agent/b/key.txt"));
    assert.equal((await call(key, session, "stat", "agent/a")).code, "ENOENT");
});
