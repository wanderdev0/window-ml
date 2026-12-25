// THE PERSON'S DOWNLOAD (`files.read`, docs/spec/FILE_MANAGE.md): the range server over the real reader and store, the
// worker's relay, who the command answers, and the client's loop that makes one file of the ranges.
import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesReadServer } from "../src/session/files-read-serve.ts";
import { FILE_READ_MAX, READ_SENTENCE as S } from "../src/session/files-read.ts";
import { readSessionFile } from "../src/sw/sw-files-read.ts";
import { readWholeFile, downloadName } from "../src/chat/file-download.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 20000 };
const HASH = "c0de0001";
const VALUE = "hunter2-hunter2-hunter2", FAKE = "FAKE-0123456789-abcdefg";
const FORMS = [{ find: VALUE, name: "KEY", put: "[KEY]", fake: FAKE }];

const REAL_SHA = "a".repeat(64);
/** A server over one session: `files` under agent/ (path to bytes or text), one attached file, and a hide rule. */
async function setup(files, { hide = [], forms = [], timeoutMs } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    const put = (path, data) => agent.commit(HASH, [{ op: "put", path, data: new Blob([data]) }], { hidden: () => false });
    if (Object.keys(files).some((p) => p.startsWith("d/"))) await agent.commit(HASH, [{ op: "mkdir", path: "d" }], { hidden: () => false });
    for (const [p, d] of Object.entries(files)) await put(p, d);
    const attached = [{ handle: "aaaaaaaa", name: "in.txt", key: "k", bytes: 5 + VALUE.length, sha256: REAL_SHA, attachedMs: 1, mime: "text/plain" }];
    const source = { attached: async () => attached, blob: async () => new Blob([`open:${VALUE}`]), secretForms: async () => forms };
    const entries = hide.map((s) => ({ id: s, effect: "hide", source: s, layer: "session" }));
    const hidden = (_s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 1 });
    let disposed = 0;
    const open = (onMasked) => { const ch = reader.openChannel("files", { formsOnce: true, onMasked }); return { ...ch, dispose: () => { disposed++; ch.dispose(); } }; };
    const server = filesReadServer({ open, timeoutMs });
    const ask = (path) => async (offset, length, version) => { const r = await server.read(HASH, path, offset, length, version); return "ok" in r ? { ok: true, data: r.ok } : { ok: false, error: { code: r.fail, message: r.message } }; };
    return { server, put, ask, attached, source, reader, disposed: () => disposed };
}
const bytesOf = async (blob) => Buffer.from(await blob.arrayBuffer());
const text = (r) => Buffer.from(r.ok.base64, "base64").toString();

// --- the bytes ---

test("a file over 512 KiB is read in ranges, each once, and comes back byte for byte", T, async () => {
    for (const size of [0, 1, FILE_READ_MAX - 1, FILE_READ_MAX, FILE_READ_MAX + 1, 2 * FILE_READ_MAX, 2 * FILE_READ_MAX + 7]) {
        const data = Buffer.from(Uint8Array.from({ length: size }, (_, i) => (i * 31 + (i >> 9)) & 0xff));
        const w = await setup({ "big.bin": data });
        const asked = [];
        const r = await readWholeFile((o, l, v) => { asked.push(o); return w.ask("agent/big.bin")(o, l, v); });
        assert.ok((await bytesOf(r.ok)).equals(data), `size ${size}`);
        assert.deepEqual(asked, Array.from({ length: Math.max(1, Math.ceil(size / FILE_READ_MAX)) }, (_, i) => i * FILE_READ_MAX), `size ${size}`);
        assert.equal(r.ok.type, "application/octet-stream");
        assert.equal(w.disposed(), asked.length, "every channel is let go");
    }
});

test("a masked file downloads as its fakes, wherever a range's edge cuts the value", T, async () => {
    const cuts = [0, 1, 7, VALUE.length - 1, VALUE.length];
    for (const cut of cuts) {
        const lead = "x".repeat(FILE_READ_MAX - cut);
        const w = await setup({ "s.txt": `${lead}${VALUE}end` }, { forms: FORMS });
        const out = (await bytesOf((await readWholeFile(w.ask("agent/s.txt"))).ok)).toString();
        assert.equal(out, `${lead}${FAKE}end`, `cut ${cut}`);
    }
});

test("one byte at a time gives no byte of a registered value either", T, async () => {
    const w = await setup({ "s.txt": `a${VALUE}b` }, { forms: FORMS });
    let out = "";
    for (let i = 0; i < VALUE.length + 2; i++) out += text(await w.server.read(HASH, "agent/s.txt", i, 1));
    assert.equal(out, `a${FAKE}b`);
});

test("an attached file downloads masked, and its answer never carries the hash of its real bytes", T, async () => {
    const w = await setup({}, { forms: FORMS });
    const r = await w.server.read(HASH, "attached/aaaaaaaa/in.txt", 0, 100);
    assert.equal(text(r), `open:${FAKE}`);
    assert.ok(!JSON.stringify(r).includes(REAL_SHA));
    assert.notEqual((await (await setup({}, { forms: FORMS })).server.read(HASH, "attached/aaaaaaaa/in.txt", 0, 100)).ok.version, r.ok.version, "the same bytes under another server's key: nothing to compare a guess with");
    assert.ok("ok" in await w.server.read(HASH, "attached/aaaaaaaa/in.txt", 3, 100, r.ok.version), "its version is good for the next range");
});

// --- what says the copy was masked ---

/** The `masked` field of each range a whole download reads, and the download's own mark. */
async function marks(w, path) {
    const each = [];
    const r = await readWholeFile(async (o, l, v) => { const a = await w.ask(path)(o, l, v); if (a.ok) each.push(a.data.masked); return a; });
    return { each, save: r.masked };
}

test("a save is marked masked when a value in it was replaced, in a later range only too, and a file with none is not", T, async () => {
    const pad = "x".repeat(FILE_READ_MAX);
    const w = await setup({ "one.txt": `a${VALUE}b`, "none.txt": "a plain file", "empty.txt": "", "late.txt": `${pad}a${VALUE}` }, { forms: FORMS });
    assert.deepEqual(await marks(w, "agent/one.txt"), { each: [true], save: true });
    assert.deepEqual(await marks(w, "agent/none.txt"), { each: [undefined], save: false });
    assert.deepEqual(await marks(w, "agent/empty.txt"), { each: [undefined], save: false });
    assert.deepEqual(await marks(w, "agent/late.txt"), { each: [undefined, true], save: true });
    assert.deepEqual(await marks(w, "attached/aaaaaaaa/in.txt"), { each: [true], save: true });
});

test("a value cut by a range's edge marks each range it changed a byte of; one beside the range, in the widened window, does not", T, async () => {
    for (const [cut, each] of [[0, [undefined, true]], [1, [true, true]], [VALUE.length - 1, [true, true]], [VALUE.length, [true, undefined]]]) {
        const w = await setup({ "s.txt": `${"x".repeat(FILE_READ_MAX - cut)}${VALUE}end` }, { forms: FORMS });
        assert.deepEqual(await marks(w, "agent/s.txt"), { each, save: true }, `cut ${cut}`);
    }
});

test("a file that already holds a fake's own text is not marked", T, async () => {
    const w = await setup({ "s.txt": `a${FAKE}b` }, { forms: FORMS });
    assert.deepEqual(await marks(w, "agent/s.txt"), { each: [undefined], save: false });
});

test("a range that is not one of a Download's own never says it was masked, so none can be narrowed onto a value", T, async () => {
    const w = await setup({ "s.txt": `a${VALUE}${"x".repeat(FILE_READ_MAX)}${VALUE}` }, { forms: FORMS });
    const size = 1 + 2 * VALUE.length + FILE_READ_MAX;
    for (const [o, l] of [[0, 1], [1, 1], [0, VALUE.length + 1], [0, FILE_READ_MAX - 1], [1, FILE_READ_MAX], [size - 1, 1], [size - 1, FILE_READ_MAX], [FILE_READ_MAX, FILE_READ_MAX - 1]]) {
        const r = await w.server.read(HASH, "agent/s.txt", o, l);
        assert.deepEqual(Object.keys(r.ok), ["size", "version", "base64"], `${l} from ${o}`);
    }
    assert.equal((await w.server.read(HASH, "agent/s.txt", 0, FILE_READ_MAX)).ok.masked, true);
    assert.equal((await w.server.read(HASH, "agent/s.txt", FILE_READ_MAX, FILE_READ_MAX)).ok.masked, true);
});

test("a file replaced after a masked range fails the download and marks nothing", T, async () => {
    const w = await setup({ "s.txt": `a${VALUE}${"x".repeat(FILE_READ_MAX)}` }, { forms: FORMS });
    const r = await readWholeFile(async (o, l, v) => { const a = await w.ask("agent/s.txt")(o, l, v); if (o === 0) await w.put("s.txt", "y".repeat(FILE_READ_MAX + 9)); return a; });
    assert.deepEqual(r, { error: S.changed });
});

test("the relay passes the mark on only as true", T, async () => {
    const ok = { size: 1, version: "v", base64: "YQ==" };
    for (const [masked, want] of [[true, { ...ok, masked: true }], [undefined, ok], [false, ok], ["yes", ok], [3, ok], [{ at: 7 }, ok]]) {
        assert.deepEqual(await readSessionFile(HASH, "agent/a", 0, FILE_READ_MAX, undefined, { send: async () => ({ ok: { ...ok, masked } }) }), { ok: want });
    }
});

// --- refusals ---

test("a hidden file, a folder, a missing path and a path that leaves the session give a fixed sentence and no byte", T, async () => {
    const w = await setup({ "h.txt": "H", "d/x.txt": "X" }, { hide: ["/files/agent/h.txt"] });
    for (const [path, fail, message] of [
        ["agent/h.txt", "forbidden", S.hidden], ["agent/d", "invalid", S.notAFile], ["agent", "invalid", S.notAFile], ["agent/none", "not-found", S.missing], ["agent/h.txt/x", "not-found", S.missing],
        ["", "invalid", S.path], ["/files/agent/d/x.txt", "invalid", S.path], ["agent/../agent/d/x.txt", "invalid", S.path], ["agent//d", "invalid", S.path], [7, "invalid", S.path], [undefined, "invalid", S.path],
    ]) assert.deepEqual(await w.server.read(HASH, path, 0, 10), { fail, message }, String(path));
    assert.deepEqual(await w.server.read("", "agent/d/x.txt", 0, 10), { fail: "unavailable", message: S.unavailable });
    assert.deepEqual(await w.server.read("another0", "agent/d/x.txt", 0, 10), { fail: "not-found", message: S.missing });
});

test("a shown name two files share reads neither", T, async () => {
    const other = "correct-horse-battery";
    const w = await setup({ [`a-${VALUE}.txt`]: "one", [`a-${other}.txt`]: "two" }, { forms: [...FORMS, { find: other, name: "KEY", put: "[KEY]", fake: "FAKE-9876543210-abcde" }] });
    assert.deepEqual(await w.server.read(HASH, "agent/a-[KEY].txt", 0, 10), { fail: "invalid", message: S.shared });
});

test("a range is whole numbers, 1 byte to 512 KiB; past the end is empty", T, async () => {
    const w = await setup({ "a.txt": "abc" });
    for (const [o, l] of [[-1, 1], [0.5, 1], [NaN, 1], ["0", 1], [undefined, 1], [0, 0], [0, -1], [0, FILE_READ_MAX + 1], [0, Infinity], [0, "1"], [2 ** 53, 1]])
        assert.deepEqual(await w.server.read(HASH, "agent/a.txt", o, l), { fail: "invalid", message: S.range }, `${o} ${l}`);
    assert.deepEqual(await w.server.read(HASH, "agent/a.txt", 0, 1, 7), { fail: "invalid", message: S.range });
    assert.equal(text(await w.server.read(HASH, "agent/a.txt", 1, FILE_READ_MAX)), "bc");
    assert.equal(text(await w.server.read(HASH, "agent/a.txt", 3, 5)), "");
    assert.equal(text(await w.server.read(HASH, "agent/a.txt", 900, 5)), "");
});

test("a file replaced between two ranges is refused, never half old and half new", T, async () => {
    const w = await setup({ "a.bin": Buffer.alloc(FILE_READ_MAX + 9, 1) });
    let n = 0;
    const r = await readWholeFile(async (o, l, v) => { if (n++ === 1) await w.put("a.bin", Buffer.alloc(FILE_READ_MAX + 9, 2)); return w.ask("agent/a.bin")(o, l, v); });
    assert.deepEqual(r, { error: S.changed });
});

test("a handle that comes to hold another file refuses the next range; a file attached under its own handle does not", T, async () => {
    const w = await setup({}), path = "attached/aaaaaaaa/in.txt";
    const { version } = (await w.server.read(HASH, path, 0, 3)).ok;
    w.attached.push({ ...w.attached[0], handle: "bbbbbbbb", key: "k2", sha256: "b".repeat(64) });
    assert.ok("ok" in await w.server.read(HASH, path, 3, 3, version), "attached again: another path");
    w.attached[0] = { ...w.attached[0], sha256: "c".repeat(64) };
    assert.deepEqual(await w.server.read(HASH, path, 3, 3, version), { fail: "conflict", message: S.changed });
    w.attached.shift();
    assert.deepEqual(await w.server.read(HASH, path, 3, 3, version), { fail: "not-found", message: S.missing });
});

test("a version is good for its own file only: another file's, a made-up one and an empty one are a conflict", T, async () => {
    const w = await setup({ "a.txt": "same", "b.txt": "same" });
    const { version } = (await w.server.read(HASH, "agent/b.txt", 0, 4)).ok;
    for (const v of [version, "attached", "", "0".repeat(32)]) assert.deepEqual(await w.server.read(HASH, "agent/a.txt", 0, 4, v), { fail: "conflict", message: S.changed }, v);
});

test("the same attached bytes under another handle or in another session have another version", T, async () => {
    const w = await setup({});
    w.attached.push({ ...w.attached[0], handle: "bbbbbbbb", key: "k2" });
    const v = async (s, h) => (await w.server.read(s, `attached/${h}/in.txt`, 0, 3)).ok.version;
    const a = await v(HASH, "aaaaaaaa");
    assert.notEqual(await v(HASH, "bbbbbbbb"), a);
    assert.notEqual(await v("another0", "aaaaaaaa"), a);
});

test("a reader that never answers is given up on, its channel let go", T, async () => {
    let gone = 0;
    const server = filesReadServer({ timeoutMs: 5, open: () => ({ setSession() {}, stat: () => new Promise(() => {}), dispose: () => { gone++; } }) });
    assert.deepEqual(await server.read(HASH, "agent/a", 0, 1), { fail: "unavailable", message: S.unavailable });
    assert.equal(gone, 1);
});

test("a short read and an unlisted error are unavailable", T, async () => {
    const ch = { setSession() {}, dispose() {}, stat: async () => ({}), open: async () => ({ fd: 1, size: 3, version: "v" }), read: async () => 1 };
    const none = { fail: "unavailable", message: S.unavailable };
    assert.deepEqual(await filesReadServer({ open: () => ch }).read(HASH, "agent/a", 0, 3), none);
    const eio = { ...ch, open: async () => { throw Object.assign(new Error("EIO: /files/agent/a"), { code: "EIO" }); } };
    assert.deepEqual(await filesReadServer({ open: () => eio }).read(HASH, "agent/a", 0, 3), none);
});

// --- the client's loop ---

test("a range that is not the one asked for ends the download, never a hole or a loop", T, async () => {
    const b = (n) => Buffer.alloc(n).toString("base64");
    for (const data of [{ size: 10, base64: b(9) }, { size: 10, base64: b(11) }, { size: 10, base64: "" }, { size: 3, base64: "%%" }]) {
        let asks = 0;
        assert.deepEqual(await readWholeFile(async () => { assert.ok(++asks < 5); return { ok: true, data: { version: "v", ...data } }; }), { error: S.unavailable }, JSON.stringify(data));
    }
});

test("a download is saved under the file's own name, a control or direction character as _", T, () => {
    for (const [p, name] of [["agent/d/a b.txt", "a b.txt"], ["attached/aaaaaaaa/r.pdf", "r.pdf"], ["agent/x\u202Egnp.exe", "x_gnp.exe"], ["agent/a\nb", "a_b"], ["agent/👩‍💻.txt", "👩‍💻.txt"]]) assert.equal(downloadName(p), name);
});

test("the store asks the second range with the first one's version", T, async () => {
    const { ChatStore } = await import("../src/chat/chat-store.ts");
    const sent = [], b = (n) => Buffer.alloc(n).toString("base64");
    const store = new ChatStore({ send: async (c) => { sent.push(c); return sent.length === 1 ? { ok: true, data: { size: FILE_READ_MAX + 1, version: "v1", base64: b(FILE_READ_MAX) } } : { ok: false, error: { code: "conflict", message: S.changed } }; } });
    assert.deepEqual(await store.downloadFile(`local:${HASH}`, "agent/a"), { error: S.changed });
    assert.deepEqual(sent.map((c) => [c.offset, c.version]), [[0, undefined], [FILE_READ_MAX, "v1"]]);
    assert.deepEqual(store.notices.value, []);
});

// --- the worker ---

test("the relay sends the resolved session, and passes on a range or a fixed sentence and nothing else", T, async () => {
    const via = (answer, sent = []) => readSessionFile(HASH, "agent/a", 0, 5, undefined, { send: async (m) => { sent.push(m); return answer; } }).then((r) => ({ r, sent }));
    const good = { size: 1, version: "v", base64: "YQ==" };
    const { r, sent } = await via({ ok: { ...good, path: "/real" } });
    assert.deepEqual(r, { ok: good });
    assert.deepEqual(sent, [{ type: "FILES_READ", session: HASH, path: "agent/a", offset: 0, length: 5 }]);
    assert.deepEqual((await via({ fail: "forbidden", message: S.hidden })).r, { fail: "forbidden", message: S.hidden });
    for (const bad of [undefined, null, {}, { ok: null }, { ok: { ...good, size: -1 } }, { ok: { ...good, base64: 1 } }, { fail: "forbidden", message: "EACCES: /files/agent/k" }, { fail: "odd", message: S.hidden }])
        assert.deepEqual((await via(bad)).r, { fail: "unavailable", message: S.unavailable }, JSON.stringify(bad));
});

test("the relay carries the version", T, async () => {
    const sent = [];
    await readSessionFile(HASH, "agent/a", 5, 5, "v1", { send: async (m) => { sent.push(m); return null; } });
    assert.deepEqual(sent, [{ type: "FILES_READ", session: HASH, path: "agent/a", offset: 5, length: 5, version: "v1" }]);
});

test("the command answers this browser's own page, and refuses every hub sender before anything is asked", T, async () => {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const calls = [], data = { size: 1, version: "v", base64: "YQ==" };
    const run = createCommandHandler({ runtime: "local", index, readFile: async (...a) => { calls.push(a); return { ok: data }; } });
    const cmd = { type: "files.read", session: { runtime: "local", hash: HASH }, path: "agent/a.txt", offset: 0, length: 10 };
    for (const scopes of [[], ["view"], ["drive"], ["view", "drive", "approve", "admin", "screen"]]) for (const hash of [HASH, "deadbeef"])
        assert.deepEqual(await run({ ...cmd, session: { runtime: "local", hash } }, { via: "hub", device: "d", scopes }), { ok: false, error: { code: "unsupported", message: S.hub } });
    for (const over of [{ path: "../x" }, { offset: -1 }, { length: FILE_READ_MAX + 1 }, { version: 3 }]) assert.equal((await run({ ...cmd, ...over })).error.code, "invalid");
    assert.deepEqual(calls, []);
    assert.deepEqual(await run(cmd), { ok: true, data });
    assert.deepEqual(calls, [[HASH, "agent/a.txt", 0, 10, undefined]]);
    const none = createCommandHandler({ runtime: "local", index });
    assert.equal((await none(cmd)).error.message, S.noRuntime);
    const broken = createCommandHandler({ runtime: "local", index, readFile: async () => { throw new Error("/Users/x"); } });
    assert.deepEqual((await broken(cmd)).error, { code: "unavailable", message: S.unavailable });
});
