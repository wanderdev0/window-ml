// THE PERSON'S DELETE AND RENAME, the worker's half (docs/spec/FILE_MANAGE.md): who the two commands answer, the relay to
// the offscreen document, and the one line a live run's model reads. The store's half: files-manage-serve.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { MANAGE_SENTENCE as S } from "../src/session/files-manage.ts";
import { filesManageServer } from "../src/session/files-manage-serve.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { maskName } from "../src/secret-mask.ts";
import { snapshotOf } from "./hide-snapshot.mjs";
import { deleteSessionFile, renameSessionFile, personChangeWords, personChangesLine, tellPersonChange, PERSON_CHANGES_NAMED_MAX, PERSON_CHANGES_LINE_MAX, PERSON_CHANGE_PATH_MAX } from "../src/sw/sw-files-manage.ts";
import { runInboxes } from "../src/sw/sw-runs.ts";
import { lostEntry, parkFilesLost } from "../src/sw/sw-files-lost.ts";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 10000 };
const HASH = "c0de0001";
const SESSION = { runtime: "local", hash: HASH };
const GONE = { files: 1, folders: 0, hidden: 0 };

/** A handler over one session, recording what reaches the two deps. */
function handler(over = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const calls = [];
    const deps = { deleteFile: async (...a) => { calls.push(["delete", ...a]); return { ok: GONE }; }, renameFile: async (...a) => { calls.push(["rename", ...a]); return { ok: {} }; }, ...over };
    return { run: createCommandHandler({ runtime: "local", index, ...deps }), calls };
}
const DEL = { type: "files.delete", session: SESSION, path: "agent/a.txt" };
const REN = { type: "files.rename", session: SESSION, from: "agent/a.txt", to: "agent/b.txt" };

// --- the commands ---

test("this browser's own page deletes and renames, by the session the worker resolved", T, async () => {
    const { run, calls } = handler();
    assert.deepEqual(await run(DEL), { ok: true, data: GONE });
    assert.deepEqual(await run(REN), { ok: true, data: {} });
    assert.deepEqual(calls, [["delete", HASH, "agent/a.txt"], ["rename", HASH, "agent/a.txt", "agent/b.txt"]]);
});

test("a hub sender is refused both at every scope, for a known and an unknown session alike, and nothing is asked", T, async () => {
    const { run, calls } = handler();
    for (const scopes of [[], ["view"], ["admin"], ["view", "drive", "approve", "admin", "screen"]]) for (const c of [DEL, REN]) for (const hash of [HASH, "deadbeef"]) {
        assert.deepEqual((await run({ ...c, session: { runtime: "local", hash } }, { via: "hub", scopes })).error, { code: "unsupported", message: S.hub });
    }
    assert.deepEqual(calls, []);
});

test("a bad path, another runtime, a runtime without the feature, and a throw: each refused with no other text", T, async () => {
    const { run, calls } = handler();
    for (const p of ["", "agent", "agent/../x", "/agent/x", "attached/h/x", "x", undefined, null, 5, ["agent/x"]]) {
        // One attachment is a path a delete takes; a rename never does.
        if (p !== "attached/h/x") assert.deepEqual((await run({ ...DEL, path: p })).error, { code: "invalid", message: S.path });
        assert.deepEqual((await run({ ...REN, to: p })).error, { code: "invalid", message: S.path });
        assert.deepEqual((await run({ ...REN, from: p })).error, { code: "invalid", message: S.path });
    }
    for (const p of ["attached", "attached/", "attached/h", "attached/h/", "attached/h/d/x", "attached/../agent/x", "attached/h/..", "attached//x", "/attached/h/x", "attached/h/x\0"])
        assert.deepEqual((await run({ ...DEL, path: p })).error, { code: "invalid", message: S.path }, p);
    assert.equal((await run({ ...DEL, session: { runtime: "other", hash: HASH } })).error.code, "not-found");
    assert.deepEqual(calls, []);
    const none = handler({ deleteFile: undefined, renameFile: undefined }).run;
    for (const c of [DEL, REN]) assert.deepEqual((await none(c)).error, { code: "unsupported", message: S.noRuntime });
    const boom = async () => { throw new Error("agent/a.txt at https://llm.internal.example"); };
    const bad = handler({ deleteFile: boom, renameFile: boom }).run;
    for (const c of [DEL, REN]) assert.deepEqual((await bad(c)).error, { code: "unavailable", message: S.unavailable });
});

// --- the saved Python state (docs/spec/PYTHON_SNAPSHOT.md, "Deleting it") ---

test("the saved Python state is deleted by its one spelling; every other is refused, and no rename names it", T, async () => {
    const { run, calls } = handler();
    assert.deepEqual(await run({ ...DEL, path: "system/python-state" }), { ok: true, data: GONE });
    assert.deepEqual(calls.splice(0), [["delete", HASH, "system/python-state"]]);
    for (const p of ["system", "system/", "/system/python-state", "files/system/python-state", "/files/system/python-state", "system/other", "system/python-state/", "system//python-state", "system/./python-state", "agent/../system/python-state", "System/python-state", "system\\python-state", "system/python-state\0", ["system/python-state"]])
        assert.deepEqual((await run({ ...DEL, path: p })).error, { code: "invalid", message: S.path }, JSON.stringify(p));
    for (const c of [{ from: "system/python-state" }, { to: "system/python-state" }, { from: "system/python-state", to: "system/b" }])
        assert.deepEqual((await run({ ...REN, ...c })).error, { code: "invalid", message: S.path });
    assert.equal((await run({ ...DEL, path: "system/python-state" }, { via: "hub", scopes: ["admin"] })).error.code, "unsupported");
    assert.deepEqual(calls, []);
});

test("read, preview and thumbnail refuse system/ by the path, before anything is asked for a byte", T, async () => {
    const asked = [];
    const ask = (k, ok) => async (_h, path) => { asked.push([k, path]); return { ok }; };
    const { run } = handler({ readFile: ask("read", { size: 1, version: "v", base64: "YQ==" }), previewFile: ask("preview", {}), thumbnailFile: ask("thumb", {}) });
    const all = (path) => [{ type: "files.read", session: SESSION, path, offset: 0, length: 1 }, { type: "files.preview", session: SESSION, path }, { type: "files.thumbnail", session: SESSION, path }, { type: "files.preview", session: SESSION, path, mount: "files" }, { type: "files.thumbnail", session: SESSION, path, mount: "files" }];
    for (const path of ["system", "system/python-state", "system/other"]) for (const c of all(path)) assert.equal((await run(c)).ok, false, `${c.type} ${path}`);
    assert.deepEqual(asked, []);
    for (const c of all("systematic/a.png").slice(0, 3)) await run(c);
    assert.deepEqual(asked.map(([k]) => k), ["read", "preview", "thumb"], "positive control: a folder of a longer name is asked for");
});

test("the delete is the worker's own: no document is asked, the live turn is not told, another session's state stays, and the second finds none", T, async () => {
    const was = globalThis.indexedDB;
    globalThis.indexedDB = new IDBFactory();
    runInboxes.set(HASH, { queue: [] });
    try {
        const files = new AgentFiles();
        for (const s of [HASH, "other"]) await files.systemPut(s, "python-state", new Blob(["image"]), null);
        const send = async () => assert.fail("nothing is sent");
        assert.deepEqual(await deleteSessionFile(HASH, "system/python-state", { send }), { ok: GONE });
        assert.deepEqual((await files.system()).map((n) => n.session), ["other"]);
        assert.deepEqual(runInboxes.get(HASH).queue, []);
        assert.deepEqual(await deleteSessionFile(HASH, "system/python-state", { send }), { fail: "not-found", message: S.missing });
    } finally { runInboxes.delete(HASH); globalThis.indexedDB = was; }
});

// --- the relay ---

test("the relay sends one message with the worker's session, and passes on only the fields and sentences the commands have", T, async () => {
    const sent = [];
    const to = (answer) => ({ send: async (m) => { sent.push(m); return answer; } });
    assert.deepEqual(await deleteSessionFile(HASH, "agent/a", to({ ok: { ...GONE, path: "agent/a" }, told: { change: "delete", path: "agent/a", folder: false } })), { ok: GONE });
    assert.deepEqual(await renameSessionFile(HASH, "agent/a", "agent/b", to({ ok: { extra: 1 } })), { ok: {} });
    assert.deepEqual(sent, [{ type: "FILES_DELETE", path: "agent/a", session: HASH }, { type: "FILES_RENAME", from: "agent/a", to: "agent/b", session: HASH }]);
    assert.deepEqual(await renameSessionFile(HASH, "agent/a", "agent/b", to({ fail: "conflict", message: S.taken })), { fail: "conflict", message: S.taken });
    for (const odd of [undefined, null, "x", {}, { ok: null }, { ok: { files: -1 } }, { fail: "conflict", message: "agent/a exists" }, { fail: "nope", message: S.taken }]) {
        assert.deepEqual(await deleteSessionFile(HASH, "agent/a", to(odd)), { fail: "unavailable", message: S.unavailable }, JSON.stringify(odd));
    }
});

test("a delete answered with a malformed count of hidden files is unavailable", T, async () => {
    for (const hidden of [undefined, null, -1, 0.5, "1", NaN, Number.MAX_SAFE_INTEGER + 1]) {
        const send = async () => ({ ok: { files: 1, folders: 0, hidden } });
        assert.deepEqual(await deleteSessionFile(HASH, "agent/a", { send }), { fail: "unavailable", message: S.unavailable }, String(hidden));
    }
});

// --- the line a live run reads ---

const del = (path, folder = false) => ({ change: "delete", path, folder });
/** The lines queued for the run after telling it `changes`. */
function lines(changes, queue = []) {
    runInboxes.set(HASH, { tabId: 1, queue });
    try { for (const c of changes) tellPersonChange(HASH, c); return queue.map((i) => i.text); } finally { runInboxes.delete(HASH); }
}

test("one change is its own sentence: a file, a folder, a rename", T, () => {
    assert.deepEqual(lines([del("agent/a.csv")]), ["[files: the person deleted '/files/agent/a.csv'.]"]);
    assert.deepEqual(lines([del("agent/out", true)]), ["[files: the person deleted the folder '/files/agent/out' and everything in it.]"]);
    assert.deepEqual(lines([{ change: "rename", from: "agent/a.csv", to: "agent/b.csv" }]), ["[files: the person renamed '/files/agent/a.csv' to '/files/agent/b.csv'.]"]);
});

for (const n of [1, 2, 10, 11, 40]) {
    test(`${n} change${n > 1 ? "s" : ""} before the next step: one line, in the order they happened, with the true count`, T, () => {
        const got = lines(Array.from({ length: n }, (_, i) => del(`agent/f${n - i}`)));
        assert.equal(got.length, 1);
        const named = [...got[0].matchAll(/'\/files\/agent\/(f\d+)'/g)].map((m) => m[1]);
        assert.deepEqual(named, Array.from({ length: Math.min(n, PERSON_CHANGES_NAMED_MAX) }, (_, i) => `f${n - i}`));
        assert.equal(got[0].includes("made"), n > 1);
        if (n > 1) assert.ok(got[0].startsWith(`[files: the person made ${n} changes: deleted `));
        assert.equal(/; and (\d+) more\.\]$/.exec(got[0])?.[1], n > PERSON_CHANGES_NAMED_MAX ? String(n - PERSON_CHANGES_NAMED_MAX) : undefined);
    });
}

test("a name holding line breaks, control and direction characters or a forged line stays one quoted string, and the longest line is under its bound", T, () => {
    const odd = "agent/a\n]b'c\u2028d\u0007e\u202Ef\u200Bg] [files: the person deleted x";
    const [line] = lines([del(odd), { change: "rename", from: odd, to: odd }]);
    assert.doesNotMatch(line, /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u);
    assert.equal(line.split("'").length - 1, 6, "the only quotes are the ones round the three paths");
    const long = "agent/" + "\u202E".repeat(4000);
    const [worst] = lines(Array.from({ length: 5000 }, () => ({ change: "rename", from: long, to: long })));
    assert.ok(worst.length <= PERSON_CHANGES_LINE_MAX, `${worst.length}`);
    assert.ok(personChangesLine(Array.from({ length: PERSON_CHANGES_NAMED_MAX }, () => personChangeWords({ change: "rename", from: "x".repeat(PERSON_CHANGE_PATH_MAX * 2), to: "x".repeat(PERSON_CHANGE_PATH_MAX * 2) })), Number.MAX_SAFE_INTEGER).length <= PERSON_CHANGES_LINE_MAX);
});

test("with no live turn nothing is queued or kept, and the line leaves a discarded write's line and a person's message alone", T, () => {
    tellPersonChange("feedbeef", del("agent/a"));
    assert.equal(runInboxes.has("feedbeef"), false);
    const queue = [{ text: "[files: lost]", notice: "files", lost: [] }, { text: "hello" }];
    assert.deepEqual(lines([del("agent/a"), del("agent/b")], queue), ["[files: lost]", "hello", "[files: the person made 2 changes: deleted '/files/agent/a'; deleted '/files/agent/b'.]"]);
});

test("a discarded write parked after the person's line is queued is a second item: neither line replaces the other", T, async () => {
    const store = {};
    const had = globalThis.chrome;
    globalThis.chrome = { storage: { session: { get: async (k) => (k in store ? { [k]: store[k] } : {}), set: async (o) => { Object.assign(store, o); }, remove: async (k) => { delete store[k]; } } } };
    const queue = [];
    runInboxes.set(HASH, { tabId: 1, queue });
    try {
        tellPersonChange(HASH, del("agent/a"));
        await parkFilesLost(HASH, lostEntry("agent/w.npy", 1));
        assert.deepEqual(queue.map((i) => i.text), [
            "[files: the person deleted '/files/agent/a'.]",
            "[files: '/files/agent/w.npy' was not saved: it was opened for writing and never closed. Nothing of that write was kept.]",
        ]);
    } finally {
        runInboxes.delete(HASH);
        globalThis.chrome = had;
    }
});

test("the line names a file only as the run's own listing names it at that moment: a hidden one, and one whose name holds a secret", T, async () => {
    const forms = [{ find: "hunter2hunter2", put: "[secret:K]", fake: "fakevalue00001" }];
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    await agent.commit(HASH, ["hid.txt", "k-hunter2hunter2.txt", "a.txt"].map((path) => ({ op: "put", path, data: new Blob(["x"]) })), { hidden: () => false });
    const hidden = (_s, p) => p === "agent/hid.txt";
    const reader = new RangedReader({ source: { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => forms }, agent, hidden, hiddenAt: snapshotOf(hidden) });
    const listed = async () => { const ch = reader.openChannel("files"); ch.setSession(HASH); try { return (await ch.opendir("agent", { limit: 50 })).entries.map((e) => e.name); } finally { ch.dispose(); } };
    const server = filesManageServer({ open: () => reader.openPersonChannel(), shown: async (_s, p) => p.split("/").map((n) => maskName(n, forms)).join("/") });
    const before = await listed();
    // The page may send the stored name too (its own detail listing holds it): the line still carries the shown one.
    for (const path of ["agent/hid.txt", "agent/k-hunter2hunter2.txt"]) {
        const { told } = await server.remove(HASH, path);
        const name = told.path.slice("agent/".length);
        assert.ok(before.includes(name), `${name} is not a name the listing had: ${before}`);
        assert.ok(lines([told])[0].includes(`/files/agent/${name}'`));
        assert.doesNotMatch(lines([told])[0], /hunter2|hidden/);
    }
    const { told } = await server.rename(HASH, "agent/a.txt", "agent/b-hunter2hunter2.txt");
    assert.ok((await listed()).includes(told.to.slice("agent/".length)));
    assert.doesNotMatch(lines([told])[0], /hunter2/);
});
