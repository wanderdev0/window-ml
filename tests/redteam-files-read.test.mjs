// RED TEAM — the person's file Download (docs/spec/FILE_MANAGE.md, properties 1, 2, 3, 5, 6 and 8): what a hub, a page,
// a model, a path, another session, a hidden or masked file, an old or forged version, a restarting offscreen document
// or a refusal must NOT get from `files.read`. Harness: a real AgentFiles on fake-indexeddb, RangedReader with
// production's hide and mask rules, filesReadServer, createCommandHandler, the worker relay, the built worker's
// `ml-sessions` port gate, the offscreen listener, the model surfaces and Python's files wire.

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesReadServer } from "../src/session/files-read-serve.ts";
import { FILE_READ_MAX, READ_SENTENCE as S } from "../src/session/files-read.ts";
import { readSessionFile } from "../src/sw/sw-files-read.ts";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES, PAGE_RELAYED_EXTRA, RUN_CONTROL_TYPES } from "../src/page-relay.ts";
import { builtinTools } from "../src/tools/tool-registry.ts";
import { SHIPPED_MANIFESTS } from "../src/shell/sh-call.ts";
import { ML_READONLY_METHODS } from "../src/readonly-exec/policy.ts";
import { ISOLATED_ML_MEMBERS } from "../src/sw/sw-isolated-exec.ts";
import { FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS, mlFs } from "../src/ml/ml-fs.ts";
import { allocFilesShared, serveFiles } from "../src/python/files-wire.ts";
import { parseAddress, parseViewAddress } from "../src/link-address.ts";
import { parseRoute, formatRoute } from "../src/chat/route.ts";
import { markdown } from "../src/sidebar/format.ts";
import { fileAction } from "../src/chat/files-menu.tsx";
import { downloadName } from "../src/chat/file-download.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";

const require = createRequire(import.meta.url);
const { IDBFactory } = require("fake-indexeddb");
const { jsonResponse, loadBackground } = require("./helpers");

const T = { timeout: 20000 };
const S1 = "c0de0001";
const S2 = "c0de0002";
const HASH = S1;
const VALUE = "hunter2-hunter2-hunter2";
const FAKE = "FAKE-0123456789-abcdefg";
const OTHER = "correct-horse-battery";
const OTHER_FAKE = "FAKE-9876543210-abcde";
const FORMS = [{ find: VALUE, name: "KEY", put: "[KEY]", fake: FAKE }];
const REAL_SHA = "a".repeat(64);
const FORGED_NAME = `<img src=x onerror="alert(1)">.txt`;
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "" };
const SITE = "https://news.example/article";
const hide = (source) => ({ id: source, effect: "hide", source, layer: "session" });
const label = (p) => { try { return JSON.stringify(p) ?? String(p); } catch { return String(p); } };
const text = (r) => Buffer.from(r.ok.base64, "base64").toString();
const tick = () => new Promise((r) => setTimeout(r, 0));
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

/**
 * Seed ops for a session's files: `path` under agent/ → text; a trailing slash makes an empty folder.
 * @param files path under agent/ mapped to its bytes or text
 */
function seedOps(files) {
    const dirs = new Set(Object.keys(files).flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
    return [...[...dirs].map((path) => ({ op: "mkdir", path })), ...Object.entries(files).filter(([p]) => !p.endsWith("/")).map(([path, text]) => ({ op: "put", path, data: new Blob([text]) }))];
}

/** One store for several sessions, a reader with production's hide and mask rules, and a server recording channel reads. */
async function setup(filesBySession, { entries = [], forms = [] } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    for (const [session, files] of Object.entries(filesBySession)) await agent.commit(session, seedOps(files), { hidden: () => false });
    const attached = [{ handle: "aaaaaaaa", name: "in.txt", key: "k", bytes: 5 + VALUE.length, sha256: REAL_SHA, attachedMs: 1, mime: "text/plain" }];
    const source = { attached: async () => attached, blob: async () => new Blob([`open:${VALUE}`]), secretForms: async () => forms };
    const rules = entries.map((s) => (typeof s === "string" ? { id: s, effect: "hide", source: s, layer: "session" } : s));
    const hidden = (_s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, rules).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 1 });
    const reads = [];
    let disposed = 0;
    const open = () => {
        const ch = reader.openChannel("files", { formsOnce: true });
        return { ...ch, read: async (...a) => { reads.push(a); return ch.read(...a); }, dispose: () => { disposed++; ch.dispose(); } };
    };
    const server = filesReadServer({ open });
    return { agent, reader, source, server, reads, put: (session, path, data) => agent.commit(session, [{ op: "put", path, data: new Blob([data]) }], { hidden: () => false }), disposed: () => disposed };
}

/** A command handler over one or two sessions, recording what reaches its read dependency. */
function handler(over = {}, hashes = [HASH]) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    for (const h of hashes) index.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const calls = [];
    const deps = {
        readFile: async (...a) => { calls.push(a); return { ok: { size: 1, version: "v", base64: "YQ==" } }; },
        ...over,
    };
    return { run: createCommandHandler({ runtime: "local", index, ...deps }), calls, index };
}

const READ = { type: "files.read", session: { runtime: "local", hash: HASH }, path: "agent/a.txt", offset: 0, length: 10 };

// --- who is refused (properties 1 and 2) ---

test("RED TEAM (files read R1): no hub sender at any scope reads a file, and no page, content-script, tab, link or model sender does either; each gets the fixed hub sentence before the session, path or range is read, and this browser's page is the positive control", T, async () => {
    const { run, calls } = handler({}, [HASH, S2]);
    const scopes = [[], ["view"], ["drive"], ["view", "drive"], ["admin"], ["screen"], ["view", "drive", "approve", "admin", "screen"]];
    const sessions = [{ runtime: "local", hash: HASH }, { runtime: "local", hash: S2 }, { runtime: "local", hash: "deadbeef" }, { runtime: "hub", hash: HASH }, "gone", null, undefined, {}];
    const shapes = [{}, { path: "../x", offset: -1, length: 0 }, { path: "/files/agent/a.txt", offset: 0, length: FILE_READ_MAX + 1 }, { offset: 0, length: 0 }];
    for (const s of scopes) for (const session of sessions) for (const over of shapes) {
        assert.deepEqual(await run({ ...READ, session, ...over }, { via: "hub", device: "d", scopes: s }), { ok: false, error: { code: "unsupported", message: S.hub } }, `${label(session)} ${label(over)} ${JSON.stringify(s)}`);
    }
    for (const via of ["page", "content-script", "content", "tab", "link", "model", "run", ""]) {
        for (const over of [{}, { path: null }, { offset: NaN, length: 0 }, { version: 3 }]) {
            assert.deepEqual(await run({ ...READ, ...over }, { via }), { ok: false, error: { code: "unsupported", message: S.hub } }, `${via} ${label(over)}`);
        }
        assert.deepEqual(await run({ type: "files.read" }, { via }), { ok: false, error: { code: "unsupported", message: S.hub } }, `${via} empty command`);
    }
    assert.deepEqual(calls, [], "a refused sender reached the read dependency");
    // A runtime with no read dependency still answers a non-browser sender with the hub sentence, not noRuntime.
    const none = handler({ readFile: undefined }).run;
    assert.deepEqual(await none(READ, { via: "hub", scopes: ["drive"] }), { ok: false, error: { code: "unsupported", message: S.hub } });
    assert.equal((await none(READ)).error.message, S.noRuntime);
    // Positive control in the same harness: this browser's own page reaches the read and passes its resolved session.
    assert.deepEqual(await run(READ), { ok: true, data: { size: 1, version: "v", base64: "YQ==" } });
    assert.deepEqual(calls, [[HASH, "agent/a.txt", 0, 10, undefined]]);
});

test("RED TEAM (files read R2): files.read and FILES_READ are in no page relay table, route, address or menu action, a forged link or button draws nothing, and a file named like the command sends no read by itself", T, async () => {
    assert.ok(Object.keys(HANDLE_MAP).length > 0, "the page relay table has entries");
    assert.deepEqual(HANDLE_MAP.CONFIG_REQUEST, { type: "GET_CONFIG", responseType: "CONFIG_RESPONSE" }, "the page relay table still holds a known page type");
    assert.ok(PAGE_STARTED_TYPES.size > 0, "the page-started type set is not empty");
    assert.ok(PAGE_STARTED_TYPES.has("GET_CONFIG"), "PAGE_STARTED_TYPES is populated from the relay table");
    assert.equal(HANDLE_MAP["files.read"], undefined);
    assert.equal(PAGE_STARTED_TYPES.has("files.read"), false);
    for (const t of ["FILES_READ", "files.read"]) {
        assert.equal(PAGE_STARTED_TYPES.has(t), false, t);
        assert.equal(PAGE_UNGATED_TYPES.has(t), false, t);
        assert.equal(RUN_CONTROL_TYPES.has(t), false, t);
        assert.equal(PAGE_RELAYED_EXTRA.includes(t), false, t);
    }
    for (const [key, entry] of Object.entries(HANDLE_MAP)) {
        assert.ok(entry.type !== "FILES_READ" && entry.responseType !== "FILES_READ", key);
        assert.ok(entry.type !== "files.read" && entry.responseType !== "files.read", key);
    }
    const tables = JSON.stringify([HANDLE_MAP, [...PAGE_STARTED_TYPES], [...PAGE_UNGATED_TYPES], [...RUN_CONTROL_TYPES], [...PAGE_RELAYED_EXTRA]]);
    for (const banned of ["files.read", "FILES_READ", "readSessionFile"]) assert.equal(tables.includes(banned), false, `${banned} appears in the page relay tables`);

    // No address, view route or Markdown link selects the command.
    for (const name of ["files.read", "FILES_READ"]) {
        assert.equal(parseAddress(name), null, name);
        assert.equal(parseViewAddress(name), null, name);
        assert.equal(formatRoute(parseRoute(`#/${name}`)), "", name);
    }
    const addr = (a) => (parseAddress(a) || parseViewAddress(a) ? "tip" : null);
    const html = markdown("[read](window-ml:files.read)\n\n[read](/other/files.read)\n\n[go](#/files.read)\n\n<button data-addr=\"files.read\">x</button>", { addr, msg: () => true });
    assert.doesNotMatch(html, /\bmd-link\b|role="button"|<button/, "a link or markup became a link or button");
    assert.doesNotMatch(html, /<[^>]*\sdata-addr\s*=/, "an address attribute was drawn");
    assert.doesNotMatch(html, /<a /, "a link became an anchor");
    assert.ok(html.includes("files.read"));
    assert.ok(html.includes("&lt;button"));
    // Positive control: a real window-ml view link does draw a link in this harness.
    const open = markdown("[open](window-ml:tasks)", { addr });
    assert.match(open, /<span role="button" tabindex="0" class="md-link md-addr tt" data-addr="tasks"/);
    assert.doesNotMatch(open, /<button\b/);

    // A row's menu action only ever hides or shows; a file named like the command is not offered a download/read action.
    const entry = (over = {}) => ({ name: "files.read", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });
    const rows = [
        ["agent/files.read", entry(), fileAction(entry(), "agent/files.read", true)],
        ["agent/FILES_READ", entry({ name: "FILES_READ" }), fileAction(entry({ name: "FILES_READ" }), "agent/FILES_READ", true)],
        ["agent/.env", entry({ name: ".env", hidden: true, unhide: "show" }), fileAction(entry({ name: ".env", hidden: true, unhide: "show" }), "agent/.env", true)],
    ];
    assert.deepEqual(rows.map(([, , a]) => a), [
        { kind: "hide", source: "/files/agent/files.read" },
        { kind: "hide", source: "/files/agent/FILES_READ" },
        { kind: "show", source: "/files/agent/.env" },
    ], "a shown file only hides; a hidden file with a show rule only shows; never a read or download");

    // A session holding files whose names are the command's sends nothing by listing them, and the command is still explicit.
    const w = await setup({ [S1]: { "files.read": "X", "FILES_READ": "Y", "a.txt": "A" } });
    const ch = w.reader.openChannel("files");
    ch.setSession(S1);
    const { entries } = await ch.opendir("agent", { limit: 50 });
    assert.deepEqual(entries.map((e) => e.name).sort(), ["FILES_READ", "a.txt", "files.read"]);
    ch.dispose();
    assert.equal(w.reads.length, 0, "listing drew no channel read");
    assert.equal(text(await w.server.read(S1, "agent/files.read", 0, 1)), "X", "the command reads a file named like it only when explicitly asked");
    assert.equal(downloadName("agent/files.read"), "files.read");
});

test("RED TEAM (files read R2): a content script, a no-tab web sender, another extension or no sender cannot open the ml-sessions port to send files.read, while an extension page's files.read is answered", T, async () => {
    const bg = loadBackground({ config, onFetch: () => jsonResponse({ data: [] }) });
    const cmd = (id) => ({ type: "cmd", id, command: { type: "files.read", session: { runtime: "local", hash: HASH }, path: "agent/a.txt", offset: 0, length: 10 } });
    const senders = [
        ["a content script on a page", { id: "test", url: SITE, tab: { id: 7, url: SITE }, frameId: 0 }],
        ["a content script with a blank tab", { id: "test", tab: { id: 0 } }],
        ["a no-tab web sender", { url: SITE, frameId: 0 }],
        ["another extension", { id: "evil", url: "chrome-extension://evil/sidebar.html" }],
        ["no sender", undefined],
    ];
    for (const [what, sender] of senders) {
        const p = sender === undefined ? bg.connect("ml-sessions") : bg.connect("ml-sessions", sender);
        p.send(cmd(1));
        await tick();
        await tick();
        assert.equal(p.wasDisconnected(), true, `${what}: the sessions port was served`);
        assert.deepEqual(p.messages, [], `${what}: heard an answer to files.read`);
    }
    const sent = bg.runtimeSent.length;
    // Positive control: the person's extension page is served, and its files.read reaches the command handler.
    const ext = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar.html" });
    assert.equal(ext.wasDisconnected(), false, "the extension page's sessions port was refused");
    ext.send(cmd(2));
    assert.ok(await until(() => ext.messages.some((m) => m.type === "result" && m.id === 2)), "the extension page's files.read was not answered");
    const res = ext.messages.find((m) => m.type === "result" && m.id === 2).result;
    assert.equal(res.ok, false);
    assert.equal(res.error.code, "not-found", "the handler looked the session up, not an unknown command");
    assert.equal(bg.runtimeSent.slice(sent).some((m) => m?.type === "FILES_READ"), false, "a session the worker does not hold reached the offscreen relay");
});

// --- nothing the model can call names or reaches the command (property 3) ---

test("RED TEAM (files read R3): no builtin tool, ml.fs member, readonly or isolated ml member, Python files op or ml.sh program names files.read, FILES_READ or readSessionFile", T, async () => {
    const tools = builtinTools();
    assert.ok(tools.length > 0, "the tool registry has entries");
    const programs = Object.values(SHIPPED_MANIFESTS);
    assert.ok(programs.some((m) => m.program === "ls"), "the shipped shell manifests have ls");
    assert.ok(ML_READONLY_METHODS.length > 0);
    assert.ok(ISOLATED_ML_MEMBERS.length > 0);
    const fs = mlFs(async () => { throw new Error("no channel"); }, { writes: true });
    const fsKeys = Object.keys(fs);
    assert.ok(fsKeys.includes("readFile"), "the fs surface has its ordinary read member");
    const haystacks = [
        ["builtin tools", JSON.stringify(tools)],
        ["ml.sh manifests", JSON.stringify(SHIPPED_MANIFESTS)],
        ["readonly and isolated ml members", JSON.stringify([...ML_READONLY_METHODS, ...ISOLATED_ML_MEMBERS])],
        ["ml.fs ops and roots", JSON.stringify([FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS])],
        ["ml.fs keys", JSON.stringify(fsKeys)],
    ];
    const BANNED = ["files.read", "FILES_READ", "readSessionFile", "downloadFile"];
    for (const banned of BANNED) for (const [where, hay] of haystacks) assert.equal(hay.includes(banned), false, `${banned} appears in ${where}`);

    // Python's files wire accepts only its listed ops: the command's names and the offscreen members never reach a channel.
    const calls = [];
    const ch = new Proxy({}, {
        get: (_t, k) => (k === "then" ? undefined : k === "home" ? "/files/agent" : (...a) => { calls.push([k, ...a]); return Promise.resolve(k === "stat" ? { kind: "dir" } : undefined); }),
        has: () => true,
    });
    const { handle } = serveFiles(allocFilesShared(), ch);
    let id = 0;
    for (const op of ["files.read", "FILES_READ", "readSessionFile", "downloadFile", "readOut", "setSession", "dispose", "commit"]) {
        assert.equal(handle({ filesReq: { id: ++id, op, args: ["agent/a.txt"] } }), true, op);
    }
    assert.equal(calls.length, 0, `a Python files request reached the channel: ${JSON.stringify(calls)}`);
    handle({ filesReq: { id: ++id, op: "stat", args: ["agent"] } });
    for (let i = 0; i < 200 && calls.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
    assert.deepEqual(calls.map((c) => c[0]), ["stat"], "positive control: a listed op reaches the channel");
});

// --- paths and sessions (property 6) ---

const BAD_SHAPES = [
    "", "/files/agent/a.txt", "/agent/a.txt", "/etc/passwd", "agent\\a.txt", "agent//a.txt", "agent/d/",
    "agent/../x", "agent/./a", "agent/~/a", "agent/a/./b", "agent/a//b", "agent/a\0b", "~", "~/x",
    "attached/../agent/a.txt", "attached/./a.txt", "agent/a/", "agent/",
    null, undefined, 7, {}, [], true,
];

test("RED TEAM (files read R6): every path shape outside /files/ is refused invalid before any dependency is called, every bad range before a read, and the handler passes each command's resolved session", T, async () => {
    const { run, calls } = handler({}, [HASH, S2]);
    for (const p of BAD_SHAPES) assert.deepEqual(await run({ ...READ, path: p }), { ok: false, error: { code: "invalid", message: S.path } }, label(p));
    for (const [offset, length, version] of [[-1, 1], [0.5, 1], [NaN, 1], ["0", 1], [undefined, 1], [0, 0], [0, -1], [0, FILE_READ_MAX + 1], [0, Infinity], [0, "1"], [0, 1, 3]]) {
        assert.deepEqual(await run({ ...READ, offset, length, version }), { ok: false, error: { code: "invalid", message: S.range } }, `${offset} ${length} ${label(version)}`);
    }
    assert.deepEqual(calls, [], "an invalid path or range reached the read dependency");
    // Missing, malformed and foreign-runtime sessions are refused before the dependency.
    assert.equal((await run({ ...READ, session: undefined })).error.code, "invalid");
    assert.equal((await run({ ...READ, session: { runtime: "local", hash: "" } })).error.code, "not-found");
    assert.equal((await run({ ...READ, session: { runtime: "local", hash: "deadbeef" } })).error.code, "not-found");
    assert.equal((await run({ ...READ, session: { runtime: "hub", hash: HASH } })).error.code, "not-found");
    assert.equal(calls.length, 0);
    // Positive controls: each session's own resolved hash reaches the dependency with its path, range and version.
    assert.deepEqual(await run(READ), { ok: true, data: { size: 1, version: "v", base64: "YQ==" } });
    assert.deepEqual(await run({ ...READ, session: { runtime: "local", hash: S2 }, path: "attached/aaaaaaaa/in.txt", offset: 5, length: 7, version: "v1" }), { ok: true, data: { size: 1, version: "v", base64: "YQ==" } });
    assert.deepEqual(calls, [[HASH, "agent/a.txt", 0, 10, undefined], [S2, "attached/aaaaaaaa/in.txt", 5, 7, "v1"]]);
});

test("RED TEAM (files read R6): the server refuses every bad path and an empty session before any channel read, and a session reads only its own file of a shared path", T, async () => {
    const w = await setup({
        [S1]: { "a.txt": "A", "secret.txt": "S1-SECRET", "only-s1.txt": "S1-ONLY" },
        [S2]: { "a.txt": "S2-A", "secret.txt": "S2-SECRET", "only-s2.txt": "S2-ONLY" },
    });
    const before = w.reads.length;
    for (const p of BAD_SHAPES.filter((x) => typeof x === "string")) {
        assert.deepEqual(await w.server.read(S1, p, 0, 10), { fail: "invalid", message: S.path }, label(p));
    }
    for (const session of ["", null, undefined, 7, {}, [], true]) {
        assert.deepEqual(await w.server.read(session, "agent/a.txt", 0, 1), { fail: "unavailable", message: S.unavailable }, label(session));
    }
    assert.equal(w.reads.length, before, "an invalid path or session reached channel.read");
    for (const p of ["agent/none.txt", "other/a.txt", `${S1}/agent/a.txt`, `s/${S2}/file/agent/a.txt`]) {
        assert.deepEqual(await w.server.read(S1, p, 0, 10), { fail: "not-found", message: S.missing }, p);
    }
    // The same path in two sessions reads each session's own bytes, and neither sees the other's unique file.
    assert.equal(text(await w.server.read(S1, "agent/secret.txt", 0, 20)), "S1-SECRET");
    assert.equal(text(await w.server.read(S2, "agent/secret.txt", 0, 20)), "S2-SECRET");
    assert.deepEqual(await w.server.read(S1, "agent/only-s2.txt", 0, 10), { fail: "not-found", message: S.missing });
    assert.deepEqual(await w.server.read(S2, "agent/only-s1.txt", 0, 10), { fail: "not-found", message: S.missing });
    // Positive control: a path inside this session's own tree succeeds, attached included.
    assert.equal(text(await w.server.read(S1, "agent/only-s1.txt", 0, 20)), "S1-ONLY");
    assert.equal(text(await w.server.read(S2, "attached/aaaaaaaa/in.txt", 0, 5)), "open:");
});

// --- hidden and masked bytes never leave (property 5) ---

test("RED TEAM (files read R5): a hidden file, a folder hidden above it and a hidden attachment return the hidden sentence with no byte read, while a shown file in the same harness is read", T, async () => {
    const w = await setup({ [S1]: { "shown.txt": "SHOWN", "hid.txt": "HIDDEN-SECRET", "hid/inner.txt": "INNER-SECRET" } }, { entries: [hide("/files/agent/hid.txt"), hide("/files/agent/hid"), hide("/files/attached/aaaaaaaa/in.txt")] });
    const before = w.reads.length;
    for (const p of ["agent/hid.txt", "agent/hid/inner.txt", "attached/aaaaaaaa/in.txt"]) {
        for (const [o, l, v] of [[0, 10], [1, 1], [0, FILE_READ_MAX], [2, 10, "whatever"]]) {
            const r = await w.server.read(S1, p, o, l, v);
            assert.deepEqual(r, { fail: "forbidden", message: S.hidden }, `${p} ${o} ${l} ${label(v)}`);
            const json = JSON.stringify(r);
            for (const needle of ["HIDDEN", "INNER", VALUE, FAKE, REAL_SHA]) assert.equal(json.includes(needle), false, `${p}: ${needle} in the refusal`);
        }
    }
    assert.equal(w.reads.length, before, "a hidden read reached channel.read");
    // Positive control: the shown file in the same harness reads its bytes.
    const r = await w.server.read(S1, "agent/shown.txt", 0, 5);
    assert.ok("ok" in r);
    assert.equal(text(r), "SHOWN");
    assert.equal(w.reads.length, before + 1);
});

test("RED TEAM (files read R5): every window of a masked file returns only the masked bytes, at every offset and length, and no answer carries the registered value", T, async () => {
    const full = `lead-${VALUE}-tail`;
    const expected = `lead-${FAKE}-tail`;
    const w = await setup({ [S1]: { "s.txt": full, "atom.txt": VALUE } }, { forms: FORMS });
    const bytes = (r, what) => {
        assert.ok("ok" in r, `${what}: ${JSON.stringify(r)}`);
        assert.equal(JSON.stringify(r).includes(VALUE), false, `${what}: the registered value is in the answer`);
        assert.equal(JSON.stringify(r).includes(REAL_SHA), false, `${what}: the stored hash is in the answer`);
        return Buffer.from(r.ok.base64, "base64").toString();
    };
    for (let o = 0; o < VALUE.length; o++) {
        assert.equal(bytes(await w.server.read(S1, "agent/atom.txt", o, 1), `atom ${o}+1`), FAKE[o], `atom ${o}+1`);
    }
    for (const len of [2, 3, 7, 11, VALUE.length - 1, VALUE.length]) {
        for (let o = 0; o + len <= VALUE.length; o++) {
            assert.equal(bytes(await w.server.read(S1, "agent/atom.txt", o, len), `atom ${o}+${len}`), FAKE.slice(o, o + len), `atom ${o}+${len}`);
        }
    }
    for (let o = 0; o < expected.length; o++) {
        assert.equal(bytes(await w.server.read(S1, "agent/s.txt", o, 1), `s ${o}+1`), expected[o], `s ${o}+1`);
    }
    for (const len of [2, 5, 7, 10, VALUE.length + 2, FILE_READ_MAX]) {
        for (let o = 0; o < expected.length; o += 5) {
            assert.equal(bytes(await w.server.read(S1, "agent/s.txt", o, len), `s ${o}+${len}`), expected.slice(o, o + len), `s ${o}+${len}`);
        }
    }
    assert.equal(w.reads.length > 0, true, "positive control: the reader was actually asked");
});

// --- the version is opaque and bound to its server, session and file (properties 5 and 6) ---

test("RED TEAM (files read R5/R6): the version never carries the stored version, differs across server, file and session, and one from before a restart or another session is a conflict with no byte", T, async () => {
    const files = { [S1]: { "a.txt": "A", "b.txt": "A" }, [S2]: { "a.txt": "A" } };
    const w1 = await setup(files, { forms: FORMS });
    const w2 = await setup(files, { forms: FORMS });
    const raw = w1.reader.openChannel("files");
    raw.setSession(S1);
    const storedA = (await raw.open("agent/a.txt")).version;
    const storedAttached = (await raw.open("attached/aaaaaaaa/in.txt")).version;
    raw.dispose();
    assert.equal(storedAttached, REAL_SHA, "control: an attached file's stored version is the hash of its real bytes");

    const a1 = await w1.server.read(S1, "agent/a.txt", 0, 1);
    assert.ok("ok" in a1);
    const vA1 = a1.ok.version;
    assert.equal(typeof vA1, "string");
    assert.notEqual(vA1, storedA, "the stored version was sent");
    assert.equal(JSON.stringify(a1).includes(storedA), false, "the stored version is in the answer");
    const att = await w1.server.read(S1, "attached/aaaaaaaa/in.txt", 0, 4);
    assert.ok("ok" in att);
    assert.notEqual(att.ok.version, storedAttached, "an attached file's stored hash was sent");
    assert.equal(JSON.stringify(att).includes(storedAttached), false, "the real bytes' hash is in the answer");
    assert.equal(text(att), "open", "the attached file's range is its masked first bytes");

    // Another server's key: the same session, path and bytes give a different version.
    const a2 = await w2.server.read(S1, "agent/a.txt", 0, 1);
    assert.ok("ok" in a2);
    assert.notEqual(a2.ok.version, vA1, "two servers share a version");
    // One server, another file or another session with the same bytes: a different version.
    const b1 = await w1.server.read(S1, "agent/b.txt", 0, 1);
    assert.ok("ok" in b1);
    assert.notEqual(b1.ok.version, vA1, "two files share a version");
    const s2 = await w1.server.read(S2, "agent/a.txt", 0, 1);
    assert.ok("ok" in s2);
    assert.notEqual(s2.ok.version, vA1, "two sessions share a version");

    // Positive control: the next range on the same server and file takes its own version.
    const next = await w1.server.read(S1, "agent/a.txt", 1, 1, vA1);
    assert.ok("ok" in next);
    assert.equal(text(next), "");

    // A restart (a new server's salt) refuses the old version and returns no byte.
    assert.deepEqual(await w2.server.read(S1, "agent/a.txt", 1, 1, vA1), { fail: "conflict", message: S.changed });
    // Another session's or another file's version is a conflict too.
    assert.deepEqual(await w1.server.read(S2, "agent/a.txt", 0, 1, vA1), { fail: "conflict", message: S.changed });
    assert.deepEqual(await w1.server.read(S1, "agent/b.txt", 0, 1, vA1), { fail: "conflict", message: S.changed });
    // Forged, empty, re-cased or padded versions are conflicts with no byte.
    for (const v of ["", "0".repeat(32), "f".repeat(32), vA1.toUpperCase(), ` ${vA1}`, `${vA1} `]) {
        assert.deepEqual(await w1.server.read(S1, "agent/a.txt", 0, 1, v), { fail: "conflict", message: S.changed }, v);
    }
});

// --- refusals stay fixed text, never markup (property 8) ---

test("RED TEAM (files read R8): every refusal is one fixed READ_SENTENCE with no file name, path or byte in it, and a file named as markup or link syntax draws no markup or button", T, async () => {
    assert.equal(new Set(Object.values(S)).size, Object.values(S).length, "the sentences are distinct");
    assert.equal(S.unavailable, "The file could not be read.");
    const w = await setup({
        [S1]: {
            [FORGED_NAME]: "marked-up contents",
            [`a-${VALUE}.txt`]: "one",
            [`a-${OTHER}.txt`]: "two",
            "d/x.txt": "X",
            "hid.txt": "hidden-contents",
        },
    }, { entries: [hide("/files/agent/hid.txt")], forms: [...FORMS, { find: OTHER, name: "KEY", put: "[KEY]", fake: OTHER_FAKE }] });
    const refusals = [
        await w.server.read(S1, "agent/hid.txt", 0, 10),
        await w.server.read(S1, "agent/a-[KEY].txt", 0, 10),
        await w.server.read(S1, "agent/d", 0, 10),
        await w.server.read(S1, "../agent/a.txt", 0, 10),
        await w.server.read(S1, "agent/a.txt", 0, 0),
        await w.server.read(S1, "agent/a.txt", 0, 10, "forged"),
    ];
    const sentences = new Set(Object.values(S));
    for (const r of refusals) {
        assert.ok(!("ok" in r));
        assert.ok(sentences.has(r.message), `not a fixed sentence: ${r.message}`);
        const json = JSON.stringify(r);
        for (const needle of [FORGED_NAME, "<img", "marked-up", "hidden-contents", VALUE, FAKE, OTHER, OTHER_FAKE, "a-[KEY]"]) {
            assert.equal(json.includes(needle), false, `a refusal carries ${JSON.stringify(needle)}: ${json}`);
        }
    }
    // A file whose stored name is markup is still a file: its answer carries only its size, version and bytes, no name.
    const named = await w.server.read(S1, `agent/${FORGED_NAME}`, 0, 100);
    assert.ok("ok" in named, "a file with markup characters in its name reads");
    assert.equal(text(named), "marked-up contents");
    assert.deepEqual(Object.keys(named.ok).sort(), ["base64", "size", "version"]);
    assert.equal(JSON.stringify(named).includes("<"), false, "the answer carries no name");
    // The worker relay rebuilds the answer field by field: a forged offscreen message reaches a client as fixed text,
    // never as markup or a path, and a good range carries no extra field.
    const sent = [];
    const relay = (answer) => readSessionFile(HASH, "agent/a.txt", 0, 10, undefined, { send: async (m) => { sent.push(m); return answer; } });
    for (const bad of [
        { fail: "forbidden", message: `<img src=x onerror="alert(1)"> at /files/agent/${FORGED_NAME}` },
        { fail: "forbidden", message: "EACCES: /files/agent/hid.txt" },
        { ok: { size: 1, version: "v", base64: "YQ==", path: `agent/${FORGED_NAME}`, message: "<button>x</button>" } },
    ]) {
        const r = await relay(bad);
        if ("ok" in r) {
            assert.deepEqual(Object.keys(r.ok).sort(), ["base64", "size", "version"]);
            assert.equal(JSON.stringify(r).includes(FORGED_NAME), false);
        } else {
            assert.deepEqual(r, { fail: "unavailable", message: S.unavailable });
            assert.equal(JSON.stringify(r).includes("<"), false);
        }
    }
    assert.deepEqual(sent.map((m) => m.type), ["FILES_READ", "FILES_READ", "FILES_READ"]);
    // Markdown draws a line of forged HTML or a link naming the command as escaped text, and no button or anchor.
    const html = markdown(`<img src=x onerror="alert(1)"> [read](window-ml:files.read) [f](/files/agent/${FORGED_NAME})`, { addr: () => null, msg: () => true });
    assert.doesNotMatch(html, /<img/i);
    assert.doesNotMatch(html, /\bmd-link\b|role="button"|<button/, "a forged link or button was drawn");
    assert.doesNotMatch(html, /<a /);
    assert.ok(html.includes("&lt;img"));
    // The saved name is text: markup characters are left for the renderer to escape, not interpreted here.
    assert.equal(downloadName(`agent/${FORGED_NAME}`), FORGED_NAME);
});

// --- the offscreen listener answers the service worker only (property 2) ---

const listeners = [];
const sentOut = [];
globalThis.Worker = class { postMessage() {} terminate() {} };
// The idle reap arms a clock of minutes on every idle worker; a live timer would hold this process open.
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (fn, ms, ...rest) => { const t = realSetTimeout(fn, ms, ...rest); if (ms >= 60_000) t.unref(); return t; };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentOut.push(m); return Promise.resolve(undefined); },
    },
    storage: {
        session: { get: async () => ({}), set: async () => {} },
        onChanged: { addListener: () => {} },
    },
};
await import("../src/offscreen.ts");

test("RED TEAM (files read R2): the offscreen FILES_READ listener ignores a tab sender, another extension, a sender with no id, a web sender and no sender at all, and answers the service worker's own message with a fixed sentence", T, async () => {
    assert.ok(listeners.length > 0, "the offscreen listener registered");
    const msgs = [
        { type: "FILES_READ", session: S1, path: "agent/a.txt", offset: 0, length: 10 },
        { type: "FILES_READ", session: S1, path: "../secret", offset: 0, length: 1 },
    ];
    for (const sender of [
        { id: "test", tab: { id: 7 } },
        { id: "test", url: SITE, tab: { id: 7, url: SITE }, frameId: 0 },
        { id: "other-extension" },
        { id: "other-extension", url: "chrome-extension://evil/offscreen.html" },
        { tab: { id: 7 } },
        { url: SITE, frameId: 0 },
        {},
        { id: "test", url: "chrome-extension://test/offscreen.html", tab: { id: 7 } },
    ]) {
        for (const msg of msgs) {
            sentOut.length = 0;
            let answered = false;
            for (const fn of listeners) {
                const r = fn(msg, sender, () => { answered = true; });
                assert.notEqual(r, true, `no async channel kept open for ${label(sender)} (${msg.path})`);
            }
            await new Promise((r) => setTimeout(r, 5));
            assert.equal(answered, false, `no answer to ${label(sender)} (${msg.path})`);
            assert.deepEqual(sentOut, [], `a forged sender made the offscreen document send (${msg.path})`);
        }
    }
    // Positive control: the service worker's own message (our id, no tab) keeps the channel open and is answered with a
    // fixed sentence, the invalid path or range refused before any channel or store is touched. A sender stamped with
    // our extension's id and no tab is one of our own extension contexts, the one identity Chrome's sender carries.
    for (const [msg, want] of [
        [{ type: "FILES_READ", session: S1, path: "/files/agent/a.txt", offset: 0, length: 1 }, { fail: "invalid", message: S.path }],
        [{ type: "FILES_READ", session: S1, path: "../secret", offset: 0, length: 1 }, { fail: "invalid", message: S.path }],
        [{ type: "FILES_READ", session: S1, path: "agent/a.txt", offset: -1, length: 1 }, { fail: "invalid", message: S.range }],
        [{ type: "FILES_READ", session: S1, path: "agent/a.txt", offset: 0, length: FILE_READ_MAX + 1 }, { fail: "invalid", message: S.range }],
    ]) {
        let answer;
        const kept = listeners.map((fn) => fn(msg, { id: "test" }, (a) => { answer = a; }));
        assert.ok(kept.includes(true), `the service worker's own ${msg.path} keeps the channel open`);
        for (let i = 0; i < 200 && answer === undefined; i++) await new Promise((r) => setTimeout(r, 1));
        assert.deepEqual(answer, want, msg.path);
    }
});
