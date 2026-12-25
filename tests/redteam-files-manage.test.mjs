// RED TEAM — the person's file delete and rename (docs/spec/FILE_MANAGE.md, properties 1-4, 6 and 7, and the coordinator's
// removeHidden rule): what a hub, a page, a model, a path or a racing change must NOT get from `files.delete`,
// `files.rename` or the store's one extra commit option. Harness: a real AgentFiles on fake-indexeddb, RangedReader with
// production's hide rule, filesManageServer, createCommandHandler, the worker relay, fsServer / ml.fs, Python's files wire
// and the offscreen listener; no built bundle is needed.

import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { randomBytes } from "node:crypto";
import { RangedReader } from "../src/session/ranged-reader.ts";
import { AgentFiles } from "../src/session/agent-files.ts";
import { filesManageServer } from "../src/session/files-manage-serve.ts";
import { MANAGE_SENTENCE as S, isAgentPath } from "../src/session/files-manage.ts";
import { NEW_NAME_REFUSED, NEW_NAME_SENTENCE } from "../src/session/new-name.ts";
import { resolveHidden } from "../src/files-hide.ts";
import { snapshotOf } from "./hide-snapshot.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { createCommandHandler } from "../src/session/session-commands.ts";
import { deleteSessionFile, renameSessionFile } from "../src/sw/sw-files-manage.ts";
import { HANDLE_MAP, PAGE_STARTED_TYPES, PAGE_UNGATED_TYPES, PAGE_RELAYED_EXTRA, RUN_CONTROL_TYPES } from "../src/page-relay.ts";
import { builtinTools } from "../src/tools/tool-registry.ts";
import { SHIPPED_MANIFESTS } from "../src/shell/sh-call.ts";
import { ML_READONLY_METHODS } from "../src/readonly-exec/policy.ts";
import { ISOLATED_ML_MEMBERS } from "../src/sw/sw-isolated-exec.ts";
import { FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS, mlFs } from "../src/ml/ml-fs.ts";
import { fsServer } from "../src/session/fs-serve.ts";
import { setFilesReader, attachFiles, filesMessage, detachFiles } from "../src/python/files-host.ts";
import { allocFilesShared, serveFiles, FS_CODES, RESP_ID, RESP_STATUS, RESP_LEN } from "../src/python/files-wire.ts";
import { parseAddress, parseViewAddress } from "../src/link-address.ts";
import { parseRoute, formatRoute } from "../src/chat/route.ts";
import { markdown } from "../src/sidebar/format.ts";
import { fileAction, runFileAction } from "../src/chat/files-menu.tsx";

const { IDBFactory } = createRequire(import.meta.url)("fake-indexeddb");
const T = { timeout: 20000 };
const S1 = "c0de0001";
const S2 = "c0de0002";
const HASH = S1;
const hide = (source) => ({ id: source, effect: "hide", source, layer: "session" });
const fresh = (n = 16) => randomBytes(Math.ceil(n / 2)).toString("hex").slice(0, n);
const label = (p) => { try { return JSON.stringify(p) ?? String(p); } catch { return String(p); } };
const hiddenOf = (entries, volumePath) => resolveHidden(volumePath, entries).hidden;

/** Seed ops for a session's files: `path` under agent/ → text; a trailing slash makes an empty folder. */
function seedOps(files) {
    const dirs = new Set(Object.keys(files).flatMap((p) => p.split("/").slice(0, -1).map((_, i, a) => a.slice(0, i + 1).join("/"))));
    return [...[...dirs].map((path) => ({ op: "mkdir", path })), ...Object.entries(files).filter(([p]) => !p.endsWith("/")).map(([path, text]) => ({ op: "put", path, data: new Blob([text]) }))];
}

/** A store with session S1 seeded, a reader with production's hide rule, the person's server, and commit option recording. */
async function setup(files, { entries = [], forms = [], session = S1 } = {}) {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    const realCommit = agent.commit.bind(agent);
    await realCommit(session, seedOps(files), { hidden: () => false });
    const optsSeen = [];
    let beforeCommit = null;
    let failCommit = null;
    agent.commit = async (s, ops, o) => {
        optsSeen.push({
            session: s,
            ops: ops.map((x) => ({ ...x })),
            keys: o ? Object.keys(o) : [],
            hasRemoveHidden: !!o && Object.prototype.hasOwnProperty.call(o, "removeHidden"),
            removeHidden: o?.removeHidden,
        });
        if (beforeCommit) await beforeCommit(s, ops, o);
        if (failCommit) throw failCommit;
        return realCommit(s, ops, o);
    };
    const source = { attached: async () => [], blob: async () => { throw new Error("none"); }, secretForms: async () => forms };
    const hidden = (s, p) => resolveHidden(p === "" ? "/files" : `/files/${p}`, entries).hidden;
    const reader = new RangedReader({ source, agent, hidden, hiddenAt: snapshotOf(hidden), now: () => 123 });
    const commits = [];
    const server = filesManageServer({ open: () => reader.openPersonChannel(), shown: async (_s, p) => p, onCommit: (s) => commits.push(s) });
    return {
        agent, reader, server, commits, entries, optsSeen, realCommit,
        set beforeCommit(fn) { beforeCommit = fn; },
        get beforeCommit() { return beforeCommit; },
        set failCommit(err) { failCommit = err; },
    };
}

/** Every path the session holds, sorted, a folder with a trailing slash. */
async function tree(agent, session = S1, dir = "") {
    const out = [];
    for (const n of await agent.children(session, dir)) {
        out.push(n.kind === "dir" ? `${n.path}/` : n.path);
        if (n.kind === "dir") out.push(...await tree(agent, session, n.path));
    }
    return out.sort();
}
const text = async (agent, path, session = S1) => (await agent.blob((await agent.node(session, path)).blob)).text();

/** A command handler over one or two sessions, recording what reaches the two deps. */
function handler(over = {}, hashes = [HASH]) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    for (const h of hashes) index.ingest({ kind: "agent", id: h, ts: 1, save: false, session: { hash: h, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const calls = [];
    const deps = {
        deleteFile: async (...a) => { calls.push(["delete", ...a]); return { ok: { files: 1, folders: 0, hidden: 0 } }; },
        renameFile: async (...a) => { calls.push(["rename", ...a]); return { ok: {} }; },
        ...over,
    };
    return { run: createCommandHandler({ runtime: "local", index, ...deps }), calls, index };
}
const DEL = { type: "files.delete", session: { runtime: "local", hash: HASH }, path: "agent/a.txt" };
const REN = { type: "files.rename", session: { runtime: "local", hash: HASH }, from: "agent/a.txt", to: "agent/b.txt" };

/** A channel that records every member called on it (for Python's files wire). */
function recordingChannel() {
    const calls = [];
    const ch = new Proxy({}, {
        get: (_t, k) => (k === "then" ? undefined : k === "home" ? "/files/agent" : (...a) => { calls.push([k, ...a]); return Promise.resolve(k === "stat" ? { kind: "dir" } : undefined); }),
        has: () => true,
    });
    return { ch, calls };
}

/** Run `body(ask)` against Python's files wire over `w`'s reader; `ask(id, op, args)` gives the reply's status code and parsed JSON. */
async function pythonWire(w, body) {
    setFilesReader(() => w.reader.openChannel("files"));
    const posted = [];
    const worker = { postMessage(m) { posted.push(m); } };
    const principal = `run:${S1}`;
    try {
        attachFiles(principal, worker);
        const shared = posted[0]?.filesShared;
        assert.ok(shared && shared.ctl instanceof SharedArrayBuffer && shared.data instanceof SharedArrayBuffer, "the files wire started");
        const ctl = new Int32Array(shared.ctl), data = new Uint8Array(shared.data);
        const ask = async (id, op, args) => {
            assert.equal(filesMessage(principal, { filesReq: { id, op, args } }), true, op);
            for (let i = 0; i < 400 && Atomics.load(ctl, RESP_ID) !== id; i++) await new Promise((r) => setTimeout(r, 1));
            assert.equal(Atomics.load(ctl, RESP_ID), id, `${op} answered`);
            const status = Atomics.load(ctl, RESP_STATUS), len = Atomics.load(ctl, RESP_LEN);
            const text = len ? new TextDecoder().decode(data.slice(0, len)) : "";
            return { code: FS_CODES[status], json: text ? JSON.parse(text) : undefined };
        };
        return await body(ask);
    } finally {
        detachFiles(principal);
        setFilesReader(null);
    }
}

const BANNED = ["files.delete", "files.rename", "FILES_DELETE", "FILES_RENAME", "removeTree", "removeHidden"];

// --- no page or hub sender is given either command (row 1, row 2) ---

test("RED TEAM (files manage R1): neither command is a page-started type or a relay entry, and FILES_DELETE/FILES_RENAME are not page-started types", T, () => {
    for (const name of ["files.delete", "files.rename"]) {
        assert.equal(Object.prototype.hasOwnProperty.call(HANDLE_MAP, name), false, name);
        assert.equal(HANDLE_MAP[name], undefined, name);
        assert.equal(PAGE_STARTED_TYPES.has(name), false, name);
    }
    for (const t of ["FILES_DELETE", "FILES_RENAME"]) {
        assert.equal(PAGE_STARTED_TYPES.has(t), false, t);
        assert.equal(PAGE_UNGATED_TYPES.has(t), false, t);
        assert.equal(RUN_CONTROL_TYPES.has(t), false, t);
        assert.equal(PAGE_RELAYED_EXTRA.includes(t), false, t);
    }
    for (const [key, entry] of Object.entries(HANDLE_MAP)) {
        assert.ok(entry.type !== "FILES_DELETE" && entry.type !== "FILES_RENAME", key);
        assert.ok(entry.responseType !== "FILES_DELETE" && entry.responseType !== "FILES_RENAME", key);
        assert.ok(entry.type !== "files.delete" && entry.type !== "files.rename", key);
    }
});

test("RED TEAM (files manage R1): a hub sender at every scope, for a known or unknown session, is refused with the fixed hub sentence before anything is looked up, and a this-browser page is the positive control", T, async () => {
    const w = await setup({ "a.txt": "A", "b.txt": "B" });
    const before = await tree(w.agent);
    const calls = [];
    const { run } = handler({
        deleteFile: async (h, p) => { calls.push(["delete", h, p]); return w.server.remove(h, p); },
        renameFile: async (h, f, t) => { calls.push(["rename", h, f, t]); return w.server.rename(h, f, t); },
    });
    const scopes = [[], ["view"], ["admin"], ["view", "drive", "approve", "admin", "screen"]];
    for (const s of scopes) for (const c of [DEL, REN]) for (const hash of [HASH, "deadbeef"]) {
        assert.deepEqual(await run({ ...c, session: { runtime: "local", hash } }, { via: "hub", scopes: s }), { ok: false, error: { code: "unsupported", message: S.hub } }, `${c.type} ${hash} ${JSON.stringify(s)}`);
    }
    for (const c of [DEL, REN]) assert.deepEqual(await run(c, { via: "hub" }), { ok: false, error: { code: "unsupported", message: S.hub } });
    assert.deepEqual(calls, []);
    assert.deepEqual(await tree(w.agent), before);
    assert.deepEqual(w.commits, []);
    // A runtime with no file deps still answers a hub sender with the hub sentence, not noRuntime.
    const none = handler({ deleteFile: undefined, renameFile: undefined }).run;
    for (const c of [DEL, REN]) assert.deepEqual(await none(c, { via: "hub", scopes: ["admin"] }), { ok: false, error: { code: "unsupported", message: S.hub } });
    // Positive control: this browser's own page reaches the store and both changes land.
    assert.equal((await run(DEL)).ok, true);
    assert.equal((await run({ ...REN, from: "agent/b.txt", to: "agent/c.txt" })).ok, true);
    assert.deepEqual(calls, [["delete", HASH, "agent/a.txt"], ["rename", HASH, "agent/b.txt", "agent/c.txt"]]);
    assert.deepEqual(await tree(w.agent), ["c.txt"]);
    assert.deepEqual(w.commits, [HASH, HASH]);
});

test("RED TEAM (files manage R2): no page, content-script, tab or link can reach the commands, and links or menu text send nothing without a person's gesture", T, async () => {
    const calls = [];
    const { run } = handler({
        deleteFile: async (...a) => { calls.push(["delete", ...a]); return { ok: { files: 1, folders: 0, hidden: 0 } }; },
        renameFile: async (...a) => { calls.push(["rename", ...a]); return { ok: {} }; },
    });
    for (const from of [{ via: "page" }, { via: "page", scopes: ["view", "admin"], trusted: true }, { via: "content-script" }, { via: "content" }, { via: "tab" }, { via: "link" }]) {
        for (const c of [DEL, REN]) assert.deepEqual(await run(c, from), { ok: false, error: { code: "unsupported", message: S.hub } }, `${c.type} ${JSON.stringify(from)}`);
    }
    assert.deepEqual(calls, []);
    for (const banned of BANNED) {
        const text = JSON.stringify([HANDLE_MAP, [...PAGE_STARTED_TYPES], [...PAGE_UNGATED_TYPES], [...RUN_CONTROL_TYPES], [...PAGE_RELAYED_EXTRA]]);
        assert.equal(text.includes(banned), false, `${banned} appears in the page relay tables`);
    }
    for (const name of ["files.delete", "files.rename"]) {
        assert.equal(parseAddress(name), null, name);
        assert.equal(parseViewAddress(name), null, name);
        assert.notEqual(formatRoute(parseRoute(`#/${name}`)), `#/${name}`, name);
        assert.equal(formatRoute(parseRoute(`#/${name}`)), "", name);
    }
    const addr = (a) => (parseAddress(a) || parseViewAddress(a) ? "tip" : null);
    const html = markdown("[delete](window-ml:files.delete)\n\n[rename](/other/agent/a.txt)\n\n[go](#/files.delete)\n\n<button data-addr=\"files.delete\">x</button>", { addr, msg: () => true });
    assert.doesNotMatch(html, /<span\b[^>]*\bmd-(?:addr|msg|file)\b|<button/, "a link or markup became a link or button");
    assert.doesNotMatch(html, /<[^>]*\sdata-addr\s*=/, "an address attribute was drawn");
    assert.doesNotMatch(html, /<a /, "a link became an anchor");
    assert.ok(html.includes("files.delete"));
    assert.ok(html.includes("&lt;button"));
    // Positive control: a real window-ml view link does draw a button in this harness.
    const open = markdown("[open](window-ml:tasks)", { addr });
    assert.match(open, /<span role="button" tabindex="0" class="md-link md-addr tt" data-addr="tasks"/);
    assert.doesNotMatch(open, /<button\b/);
    // Menu text and the row menu only send policy.files (hide) or open a confirm (show/remove), never a file command.
    const entry = (over = {}) => ({ name: "a.txt", kind: "file", size: 1, mtimeMs: 1, hidden: false, readonly: false, ...over });
    const sent = [];
    const store = { send: async (m) => { sent.push(m); } };
    const acts = [
        ["agent/a.txt", entry(), fileAction(entry(), "agent/a.txt", true)],
        ["agent/files.delete", entry({ name: "files.delete" }), fileAction(entry({ name: "files.delete" }), "agent/files.delete", true)],
        ["agent/files.rename", entry({ name: "files.rename" }), fileAction(entry({ name: "files.rename" }), "agent/files.rename", true)],
        ["agent/.env", entry({ name: ".env", hidden: true, unhide: "show" }), fileAction(entry({ name: ".env", hidden: true, unhide: "show" }), "agent/.env", true)],
        ["agent/a.txt", entry({ hidden: true, unhide: "remove", hiddenBy: "pol-1" }), fileAction(entry({ hidden: true, unhide: "remove", hiddenBy: "pol-1" }), "agent/a.txt", true)],
    ];
    for (const [, , a] of acts) assert.ok(a && ["hide", "show", "remove"].includes(a.kind), JSON.stringify(a));
    for (const [, e, a] of acts) await runFileAction(store, `local:${HASH}`, e, e.name, a);
    assert.deepEqual(sent.map((m) => m.type), ["policy.files", "policy.files", "policy.files"], "only the three hide actions send anything, and each only hides");
    for (const m of sent) {
        assert.equal(m.op, "add");
        assert.equal(m.effect, "hide");
        assert.equal(m.scope, "session");
        assert.deepEqual(Object.keys(m).sort(), ["effect", "op", "scope", "session", "source", "type"]);
    }
    assert.deepEqual(sent[0], { type: "policy.files", session: { runtime: "local", hash: HASH }, op: "add", effect: "hide", source: "/files/agent/a.txt", scope: "session" });
    assert.equal(sent.some((m) => m.type === "FILES_DELETE" || m.type === "FILES_RENAME" || m.type === "files.delete" || m.type === "files.rename"), false);
});

// --- nothing the model can call reaches either command (row 3) ---

test("RED TEAM (files manage R3): no builtin tool, ml.fs member, readonly or isolated ml member, Python files op or ml.sh program names either command or removeTree/removeHidden", T, async () => {
    const tools = builtinTools();
    assert.ok(tools.length > 0, "the tool registry has entries");
    const programs = Object.values(SHIPPED_MANIFESTS);
    assert.ok(programs.some((m) => m.program === "rm") && programs.some((m) => m.program === "ls"), "the shipped shell manifests have rm and ls");
    assert.ok(ML_READONLY_METHODS.length > 0);
    assert.ok(ISOLATED_ML_MEMBERS.length > 0);
    const fs = mlFs(async () => { throw new Error("no channel"); }, { writes: true });
    const fsKeys = Object.keys(fs);
    assert.ok(fsKeys.includes("rename") && fsKeys.includes("rm"), "the fs surface has its ordinary write members");
    const haystacks = [
        ["builtin tools", JSON.stringify(tools)],
        ["ml.sh manifests", JSON.stringify(SHIPPED_MANIFESTS)],
        ["readonly and isolated ml members", JSON.stringify([...ML_READONLY_METHODS, ...ISOLATED_ML_MEMBERS])],
        ["ml.fs ops and roots", JSON.stringify([FS_READ_OPS, FS_WRITE_OPS, ML_FS_NAME_WRITES, ML_FS_ROOTS])],
        ["ml.fs keys", JSON.stringify(fsKeys)],
    ];
    for (const banned of BANNED) for (const [where, hay] of haystacks) assert.equal(hay.includes(banned), false, `${banned} appears in ${where}`);
    assert.equal(ML_FS_NAME_WRITES.delete, undefined);
    // Python's files wire accepts only its listed ops: removeTree/removeHidden/delete and the offscreen members never reach a channel.
    const rec = recordingChannel();
    const { handle } = serveFiles(allocFilesShared(), rec.ch);
    let id = 0;
    for (const op of ["removeTree", "removeHidden", "delete", "files.delete", "files.rename", "setSession", "dispose", "cellOpen", "cellClose", "commit"]) {
        assert.equal(handle({ filesReq: { id: ++id, op, args: ["agent/hidden.txt"] } }), true, op);
    }
    assert.equal(rec.calls.length, 0, `a Python files request reached the channel: ${JSON.stringify(rec.calls)}`);
    // Positive control: a listed op does reach the channel.
    handle({ filesReq: { id: ++id, op: "stat", args: ["agent"] } });
    for (let i = 0; i < 200 && rec.calls.length === 0; i++) await new Promise((r) => setTimeout(r, 1));
    assert.ok(rec.calls.length >= 1, "the listed op did not reach the channel");
    assert.deepEqual(rec.calls.map((c) => c[0]), ["stat"]);
});

test("RED TEAM (files manage R3): an ordinary files channel and a cell channel have no removeTree, cannot delete a hidden file, and their commits never carry removeHidden", T, async () => {
    const w = await setup({ "a.txt": "A", "b.txt": "B", "hid.txt": "H", "hid/": "" }, { entries: [hide("/files/agent/hid.txt"), hide("/files/agent/hid")] });
    const ch = w.reader.openChannel("files");
    ch.setSession(S1);
    assert.equal("removeTree" in ch, false);
    assert.equal(ch.removeTree, undefined);
    const scope = ch.cellOpen();
    assert.equal(typeof scope, "string");
    assert.equal(ch.removeTree, undefined);
    const t = await ch.begin();
    await assert.rejects(ch.unlink("agent/hid.txt", t), { code: "EACCES" });
    await assert.rejects(ch.rmdir("agent/hid", t), { code: "EACCES" });
    // A cell's commit and a rename cannot smuggle the option in as an extra argument.
    await ch.rename("agent/a.txt", "agent/c.txt", t, { removeHidden: true });
    await ch.commitTx(t, { removeHidden: true });
    assert.deepEqual(await tree(w.agent), ["b.txt", "c.txt", "hid.txt", "hid/"]);
    assert.equal(await text(w.agent, "c.txt"), "A");
    assert.equal(await text(w.agent, "hid.txt"), "H");
    assert.equal(hiddenOf(w.entries, "/files/agent/hid.txt"), true);
    assert.equal(hiddenOf(w.entries, "/files/agent/hid"), true);
    const last = w.optsSeen.at(-1);
    assert.equal(last.hasRemoveHidden, false);
    assert.equal(last.removeHidden, undefined);
    assert.equal(last.keys.includes("scopes"), true, "the cell's scope is on the commit");
    assert.equal(last.ops.some((o) => "removeHidden" in o), false);
    ch.dispose();
});

test("RED TEAM (files manage R3): a file named like a command, a transcript line or a markdown button sends neither command by itself", T, async () => {
    const w = await setup({ "files.delete": "D", "files.rename": "R", "FILES_DELETE": "X", "FILES_RENAME": "Y" });
    const ch = w.reader.openChannel("files");
    ch.setSession(S1);
    const { entries } = await ch.opendir("agent", { limit: 50 });
    const names = entries.map((e) => e.name);
    for (const n of ["files.delete", "files.rename", "FILES_DELETE", "FILES_RENAME"]) assert.ok(names.includes(n), n);
    const { fd } = await ch.open("agent/files.delete");
    const buf = new Uint8Array(16);
    const n = await ch.read(fd, 0, 16, buf);
    assert.equal(new TextDecoder().decode(buf.subarray(0, n)), "D");
    await ch.close(fd);
    ch.dispose();
    assert.deepEqual(w.commits, []);
    assert.deepEqual(w.optsSeen, []);
    const line = "[delete](window-ml:files.delete) [rename](/other/agent/files.rename) <button data-addr=\"files.delete\">go</button>";
    const html = markdown(line, { addr: (a) => (parseAddress(a) || parseViewAddress(a) ? "tip" : null), msg: () => true });
    assert.doesNotMatch(html, /<span\b[^>]*\bmd-(?:addr|msg|file)\b|<button/);
    assert.doesNotMatch(html, /<[^>]*\sdata-addr\s*=/);
    assert.doesNotMatch(html, /<a /);
    assert.ok(html.includes("files.delete") && html.includes("files.rename"));
    assert.ok(html.includes("&lt;button"));
});

// --- hidden files stay hidden through every rename and every ordinary commit (row 4) ---

test("RED TEAM (files manage R4): a hidden file, a folder holding one, a folder above a hidden child, or a shown file aimed at a hidden path is refused at the call and stays where it is, still hidden", T, async () => {
    const w = await setup({
        "a.txt": "A", "secret.txt": "S", "mix/h.txt": "H", "mix/v.txt": "V",
        "d/x.txt": "X", "hid/k.txt": "K", "src/h.txt": "SH",
    }, {
        entries: [
            hide("/files/agent/secret.txt"), hide("/files/agent/mix/h.txt"), hide("/files/agent/hid"),
            hide("/files/agent/landing.txt"), hide("/files/agent/dest/h.txt"),
        ],
    });
    const before = await tree(w.agent);
    const rows = [
        ["agent/secret.txt", "agent/c.txt"],
        ["agent/mix", "agent/moved"],
        ["agent/a.txt", "agent/secret.txt"],
        ["agent/a.txt", "agent/landing.txt"],
        ["agent/hid", "agent/out"],
        ["agent/src", "agent/dest"],
    ];
    for (const [from, to] of rows) {
        assert.deepEqual(await w.server.rename(S1, from, to), { fail: "forbidden", message: S.hidden }, `${from} -> ${to}`);
    }
    assert.deepEqual(await tree(w.agent), before);
    assert.deepEqual(w.commits, []);
    assert.deepEqual(w.optsSeen, []);
    assert.equal(await text(w.agent, "secret.txt"), "S");
    assert.equal(await text(w.agent, "a.txt"), "A");
    assert.equal(await text(w.agent, "mix/h.txt"), "H");
    assert.equal(hiddenOf(w.entries, "/files/agent/secret.txt"), true);
    assert.equal(hiddenOf(w.entries, "/files/agent/mix/h.txt"), true);
    assert.equal(hiddenOf(w.entries, "/files/agent/moved/h.txt"), false);
    assert.equal(hiddenOf(w.entries, "/files/agent/landing.txt"), true);
    // Positive control in the same harness: a shown rename does land, and touches no hidden file.
    assert.deepEqual(await w.server.rename(S1, "agent/a.txt", "agent/b.txt"), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: "agent/b.txt" } });
    assert.equal(await text(w.agent, "b.txt"), "A");
    assert.equal(hiddenOf(w.entries, "/files/agent/secret.txt"), true);
    assert.deepEqual(w.commits, [S1]);
});

test("RED TEAM (files manage R4): a rename whose source, destination or moved child becomes hidden before the commit is refused and moves nothing", T, async () => {
    for (const [hidePath, from, to] of [
        ["/files/agent/a.txt", "agent/a.txt", "agent/c.txt"],
        ["/files/agent/c.txt", "agent/a.txt", "agent/c.txt"],
        ["/files/agent/d/x.txt", "agent/d", "agent/d2"],
        ["/files/agent/d2/x.txt", "agent/d", "agent/d2"],
    ]) {
        const w = await setup({ "a.txt": "A", "b.txt": "B", "d/x.txt": "X" });
        const ch = w.reader.openChannel("files");
        ch.setSession(S1);
        const t = await ch.begin();
        await ch.rename(from, to, t);
        w.entries.push(hide(hidePath));
        const before = await tree(w.agent);
        await assert.rejects(ch.commitTx(t), (e) => e.code === "EACCES", `${from} -> ${to}, hidden ${hidePath}`);
        assert.deepEqual(await tree(w.agent), before, hidePath);
        assert.equal(hiddenOf(w.entries, hidePath), true, hidePath);
        assert.equal(await w.agent.node(S1, from === "agent/d" ? "d2" : "c.txt"), null, hidePath);
        ch.dispose();
    }
});

// --- paths: only an agent/ path in this session (row 6) ---

// Not `attached/<handle>/<name>`: `files.delete` alone accepts that one shape, and only that shape.
const BAD_PATHS = [
    "", "agent", "agent/", "/files/agent/a.txt", "/agent/a.txt", "/etc/passwd", "agent\\a.txt", "agent//a.txt",
    "agent/d/", "a.txt", "agent/../x", "agent/./a", "agent/~/a", "agent/a/./b", "agent/a//b",
    "agent/a\0b", `agent/../${S2}/a.txt`, `${S2}/agent/a.txt`, `s/${S2}/file/agent/a.txt`,
    null, undefined, 7, {}, [], true,
];
const BAD_ATTACHED = [
    "attached", "attached/", "attached/h", "attached/h/", "attached/h/d/x", "attached/./a", "attached/h/./a",
    "attached/../agent/a.txt", "attached/h/..", "attached//a.txt", "/attached/h/a.txt", "/files/attached/h/a.txt",
    "Attached/h/a.txt", "attached/h/a\0b", "attached\\h\\a.txt",
];
const ALL_BAD = [...BAD_PATHS, ...BAD_ATTACHED];

test("RED TEAM (files manage R6): every path outside this session's agent/ tree and every attached/ shape other than one file is refused invalid before any dependency is called, and a valid path of each kind succeeds in the same harness", T, async () => {
    const { run, calls } = handler();
    for (const p of ALL_BAD) {
        assert.deepEqual(await run({ ...DEL, path: p }), { ok: false, error: { code: "invalid", message: S.path } }, `delete ${label(p)}`);
        assert.deepEqual(await run({ ...REN, from: p }), { ok: false, error: { code: "invalid", message: S.path } }, `rename from ${label(p)}`);
        assert.deepEqual(await run({ ...REN, to: p }), { ok: false, error: { code: "invalid", message: S.path } }, `rename to ${label(p)}`);
    }
    // The old shape of this row: one attached file is now a delete, and is still not a rename source or destination.
    assert.deepEqual(await run({ ...REN, from: "attached/h/a.txt" }), { ok: false, error: { code: "invalid", message: S.path } });
    assert.deepEqual(await run({ ...REN, to: "attached/h/a.txt" }), { ok: false, error: { code: "invalid", message: S.path } });
    assert.equal(calls.length, 0);
    // Positive control per command in the same harness, including the one accepted attached/ shape.
    assert.deepEqual(await run(DEL), { ok: true, data: { files: 1, folders: 0, hidden: 0 } });
    assert.deepEqual(await run(REN), { ok: true, data: {} });
    assert.deepEqual(await run({ ...DEL, path: "attached/h/a.txt" }), { ok: true, data: { files: 1, folders: 0, hidden: 0 } });
    assert.deepEqual(calls, [["delete", HASH, "agent/a.txt"], ["rename", HASH, "agent/a.txt", "agent/b.txt"], ["delete", HASH, "attached/h/a.txt"]]);
    // The worker's own delete path takes a valid attached path without the offscreen document and answers an absent
    // attachment not-found; it sends nothing offscreen for it.
    assert.deepEqual(await deleteSessionFile(HASH, "attached/h/a.txt"), { fail: "not-found", message: S.missing });
});

test("RED TEAM (files manage R6): the server refuses every bad path with no effect on either of two sessions' trees, and one valid delete and rename still succeed in the same harness", T, async () => {
    const w = await setup({ "a.txt": "A", "ok.txt": "OK", "keep.txt": "K" });
    await w.realCommit(S2, seedOps({ "a.txt": "S2-A", "keep.txt": "S2-K" }), { hidden: () => false });
    w.optsSeen.length = 0;
    w.commits.length = 0;
    const before1 = await tree(w.agent, S1), before2 = await tree(w.agent, S2);
    for (const p of ALL_BAD) {
        assert.deepEqual(await w.server.remove(S1, p), { fail: "invalid", message: S.path }, `remove ${label(p)}`);
        assert.deepEqual(await w.server.rename(S1, p, "agent/x"), { fail: "invalid", message: S.path }, `rename from ${label(p)}`);
        assert.deepEqual(await w.server.rename(S1, "agent/a.txt", p), { fail: "invalid", message: S.path }, `rename to ${label(p)}`);
    }
    // The offscreen server still takes no attached/ path, on remove or rename, in either direction.
    for (const p of ["attached/h/a.txt", "attached/h/ok.txt"]) {
        assert.deepEqual(await w.server.remove(S1, p), { fail: "invalid", message: S.path }, `remove ${p}`);
        assert.deepEqual(await w.server.rename(S1, p, "agent/x"), { fail: "invalid", message: S.path }, `rename from ${p}`);
        assert.deepEqual(await w.server.rename(S1, "agent/a.txt", p), { fail: "invalid", message: S.path }, `rename to ${p}`);
    }
    for (const sess of ["", null, undefined, {}, 5]) {
        assert.deepEqual(await w.server.remove(sess, "agent/a.txt"), { fail: "unavailable", message: S.unavailable });
        assert.deepEqual(await w.server.rename(sess, "agent/a.txt", "agent/x"), { fail: "unavailable", message: S.unavailable });
    }
    assert.deepEqual(await w.server.remove("unknown-session", "agent/a.txt"), { fail: "not-found", message: S.missing });
    // A path that names another session's hash is only a literal path in this session, and reaches no other tree.
    assert.deepEqual(await w.server.remove(S1, `agent/${S2}/a.txt`), { fail: "not-found", message: S.missing });
    assert.deepEqual(await w.server.rename(S1, `agent/${S2}/a.txt`, "agent/x"), { fail: "not-found", message: S.missing });
    assert.deepEqual(await tree(w.agent, S1), before1);
    assert.deepEqual(await tree(w.agent, S2), before2);
    assert.deepEqual(w.optsSeen, []);
    assert.deepEqual(w.commits, []);
    // Positive control per command in the same harness.
    assert.deepEqual(await w.server.remove(S1, "agent/ok.txt"), { ok: { files: 1, folders: 0, hidden: 0 }, told: { change: "delete", path: "agent/ok.txt", folder: false } });
    assert.deepEqual(await w.server.rename(S1, "agent/a.txt", "agent/renamed.txt"), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: "agent/renamed.txt" } });
    assert.deepEqual(await tree(w.agent, S1), ["keep.txt", "renamed.txt"]);
    assert.equal(await text(w.agent, "renamed.txt"), "A");
    assert.deepEqual(await tree(w.agent, S2), before2);
    assert.deepEqual(w.commits, [S1, S1]);
    // Another session's own tree changes only when that session is named.
    assert.deepEqual(await w.server.rename(S1, "agent/keep.txt", "agent/keep1.txt"), { ok: {}, told: { change: "rename", from: "agent/keep.txt", to: "agent/keep1.txt" } });
    assert.deepEqual(await tree(w.agent, S2), before2);
    assert.equal(await text(w.agent, "keep.txt", S2), "S2-K");
    assert.deepEqual(await w.server.remove(S2, "agent/a.txt"), { ok: { files: 1, folders: 0, hidden: 0 }, told: { change: "delete", path: "agent/a.txt", folder: false } });
    assert.deepEqual(await tree(w.agent, S2), ["keep.txt"]);
    assert.equal(await text(w.agent, "keep1.txt", S1), "K");
});

test("RED TEAM (files manage R6): every code point in NEW_NAME_REFUSED is refused at the start, middle, end and in a new folder segment of a new name, on files.rename and the ordinary channel, leaving the tree unchanged", { timeout: 120000 }, async () => {
    const cps = NEW_NAME_REFUSED.flatMap(([a, b]) => Array.from({ length: b - a + 1 }, (_, i) => a + i));
    assert.ok(cps.includes(0x00) && cps.includes(0x1f) && cps.includes(0x7f) && cps.includes(0x9f) && cps.includes(0x2028) && cps.includes(0x202e) && cps.includes(0x2069), "the enumerated set covers the refused ranges");
    const w = await setup({ "a.txt": "A", "b.txt": "B" });
    const before = await tree(w.agent);
    const serve = fsServer(() => w.reader.openChannel("files"));
    const transport = async (op, args) => {
        const r = await serve.call("exec-1", S1, op, args);
        if (r && typeof r === "object" && "code" in r) throw Object.assign(new Error(String(r.code)), { code: r.code });
        return r && typeof r === "object" && "ok" in r ? r.ok : undefined;
    };
    const mfs = mlFs(transport, { writes: true });
    let id = 0;
    try {
        await pythonWire(w, async (ask) => {
            const begun = await ask(++id, "begin", []);
            assert.equal(begun.code, "OK");
            const txn = begun.json;
            assert.equal(typeof txn, "number");
            for (const cp of cps) {
                const c = String.fromCodePoint(cp);
                const shapes = [
                    ["start", `agent/${c}mid.txt`],
                    ["middle", `agent/mid${c}dle.txt`],
                    ["end", `agent/tail.txt${c}`],
                    ["folder", `agent/new${c}dir/x.txt`],
                ];
                for (const [where, to] of shapes) {
                    const tag = `U+${cp.toString(16).toUpperCase().padStart(4, "0")} ${where}`;
                    assert.deepEqual(await w.server.rename(S1, "agent/a.txt", to), cp === 0 ? { fail: "invalid", message: S.path } : { fail: "invalid", message: S.name }, `files.rename ${tag}`);
                    const mErr = await mfs.rename("/files/agent/a.txt", `/files/${to}`).then(() => null, (e) => e);
                    assert.ok(mErr, `ml.fs accepted ${tag}`);
                    if (cp === 0) assert.equal(mErr.code, "ERR_INVALID_ARG_VALUE", `ml.fs ${tag}: ${mErr.code}`);
                    else {
                        assert.equal(mErr.code, "EINVAL", `ml.fs ${tag}: ${mErr.code}`);
                        assert.equal(mErr.message, `EINVAL: ${NEW_NAME_SENTENCE}, rename`, `ml.fs ${tag}`);
                    }
                    const py = await ask(++id, "rename", ["agent/a.txt", to, txn]);
                    if (cp === 0) assert.equal(py.code, "ENOENT", `Python wire ${tag}: ${JSON.stringify(py)}`);
                    else {
                        assert.equal(py.code, "EINVAL", `Python wire ${tag}: ${JSON.stringify(py)}`);
                        assert.deepEqual(py.json, { message: `EINVAL: ${NEW_NAME_SENTENCE}` }, `Python wire ${tag}`);
                    }
                }
                // A new folder itself (not only a path through it), on the ordinary channel.
                const dir = `agent/new${c}dir`;
                const mkErr = await mfs.mkdir(`/files/${dir}`).then(() => null, (e) => e);
                assert.ok(mkErr, `ml.fs mkdir accepted ${dir}`);
                if (cp === 0) assert.equal(mkErr.code, "ERR_INVALID_ARG_VALUE", "ml.fs mkdir U+0000");
                else {
                    assert.equal(mkErr.code, "EINVAL", `ml.fs mkdir U+${cp.toString(16)}`);
                    assert.equal(mkErr.message, `EINVAL: ${NEW_NAME_SENTENCE}, mkdir`, `ml.fs mkdir U+${cp.toString(16)}`);
                }
                const pym = await ask(++id, "mkdir", [dir, txn]);
                if (cp === 0) assert.equal(pym.code, "ENOENT", `Python wire mkdir U+0000: ${JSON.stringify(pym)}`);
                else {
                    assert.equal(pym.code, "EINVAL", `Python wire mkdir U+${cp.toString(16)}: ${JSON.stringify(pym)}`);
                    assert.deepEqual(pym.json, { message: `EINVAL: ${NEW_NAME_SENTENCE}` }, `Python wire mkdir U+${cp.toString(16)}`);
                }
            }
            assert.equal((await ask(++id, "abortTx", [txn])).code, "OK");
        });
        assert.deepEqual(await tree(w.agent), before);
        assert.deepEqual(w.commits, []);
        assert.deepEqual(w.optsSeen, []);
    } finally {
        serve.end("exec-1");
    }
});

test("RED TEAM (files manage R6): an older stored file with a refused character still lists, reads, writes, renames to a clean name and deletes, its folder still takes a clean name, moving it under its old name is refused, and allowed joiners and marks are accepted", T, async () => {
    const OLD = "old\u0007name.txt";
    const OLD2 = "gone\u0008old.txt";
    const OLDDIR = "old\u0009dir";
    const w = await setup({ "a.txt": "A", "b.txt": "B" });
    // A refused character is still a literal path character for delete: removing a name never stored is not-found.
    assert.equal(isAgentPath("agent/a\u0007b"), true);
    assert.deepEqual(await w.server.remove(S1, "agent/a\u0007b"), { fail: "not-found", message: S.missing });
    assert.equal(await text(w.agent, "a.txt"), "A");
    await w.realCommit(S1, seedOps({ [OLD]: "OLD", [OLD2]: "GONE", [`${OLDDIR}/inner.txt`]: "IN" }), { hidden: () => false });
    assert.equal(await text(w.agent, OLD), "OLD");
    const ch = w.reader.openChannel("files");
    ch.setSession(S1);
    const { entries } = await ch.opendir("agent", { limit: 50 });
    const names = entries.map((e) => e.name);
    for (const name of [OLD, OLD2, OLDDIR]) assert.ok(names.includes(name), `listing missed ${JSON.stringify(name)}`);
    // Read and write the older file: a path something is stored at sets no name.
    const { fd, size } = await ch.open(`agent/${OLD}`);
    const buf = new Uint8Array(size);
    const n = await ch.read(fd, 0, size, buf);
    assert.equal(new TextDecoder().decode(buf.subarray(0, n)), "OLD");
    await ch.close(fd);
    const t = await ch.begin();
    const { wfd } = await ch.openWrite(`agent/${OLD}`, "w", t);
    await ch.write(wfd, 0, new TextEncoder().encode("UPDATED"));
    await ch.closeWrite(wfd);
    await ch.commitTx(t);
    assert.equal(await text(w.agent, OLD), "UPDATED");
    ch.dispose();
    // A cleanly named file under the older folder is accepted: the stored segment sets no name.
    assert.deepEqual(await w.server.rename(S1, "agent/a.txt", `agent/${OLDDIR}/clean.txt`), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: `agent/${OLDDIR}/clean.txt` } });
    assert.equal(await text(w.agent, `${OLDDIR}/clean.txt`), "A");
    // Moving the older file under its old name is refused: a new path sets the name again.
    const beforeMove = await tree(w.agent);
    assert.deepEqual(await w.server.rename(S1, `agent/${OLD}`, `agent/${OLDDIR}/${OLD}`), { fail: "invalid", message: S.name });
    assert.deepEqual(await tree(w.agent), beforeMove);
    assert.equal(await text(w.agent, OLD), "UPDATED");
    // Renaming the older file to a clean name is allowed and keeps its bytes.
    assert.deepEqual(await w.server.rename(S1, `agent/${OLD}`, "agent/clean.txt"), { ok: {}, told: { change: "rename", from: `agent/${OLD}`, to: "agent/clean.txt" } });
    assert.equal(await text(w.agent, "clean.txt"), "UPDATED");
    assert.equal(await w.agent.node(S1, OLD), null);
    // Deleting an older file by its old name, and the cleanly renamed one, are allowed.
    assert.deepEqual(await w.server.remove(S1, `agent/${OLD2}`), { ok: { files: 1, folders: 0, hidden: 0 }, told: { change: "delete", path: `agent/${OLD2}`, folder: false } });
    assert.equal(await w.agent.node(S1, OLD2), null);
    assert.deepEqual(await w.server.remove(S1, "agent/clean.txt"), { ok: { files: 1, folders: 0, hidden: 0 }, told: { change: "delete", path: "agent/clean.txt", folder: false } });
    // Allowed characters: ZWJ, ZWNJ, U+200E, U+200F and variation selectors are accepted names.
    const w2 = await setup({ "a.txt": "A" });
    for (const cp of [0x200D, 0x200C, 0x200E, 0x200F, 0xFE0F, 0xE0100]) {
        const name = `a${String.fromCodePoint(cp)}b.txt`;
        assert.deepEqual(await w2.server.rename(S1, "agent/a.txt", `agent/${name}`), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: `agent/${name}` } }, `U+${cp.toString(16)} accepted`);
        assert.equal(await text(w2.agent, name), "A");
        assert.deepEqual(await w2.server.rename(S1, `agent/${name}`, "agent/a.txt"), { ok: {}, told: { change: "rename", from: `agent/${name}`, to: "agent/a.txt" } }, `U+${cp.toString(16)} accepted back`);
        assert.equal(await text(w2.agent, "a.txt"), "A");
    }
});

test("RED TEAM (files manage R6): a hub or page sender is refused before the new-name rule reads the name, and the refusal text carries none of the name's surrounding text", T, async () => {
    const A = "ZXQA", B = "YQBZ";
    const bad = `agent/${A}\u0007${B}.txt`;
    const { run, calls } = handler({
        deleteFile: async (...a) => { calls.push(["delete", ...a]); return { ok: { files: 1, folders: 0, hidden: 0 } }; },
        renameFile: async (...a) => { calls.push(["rename", ...a]); return { ok: {} }; },
    });
    for (const from of [{ via: "hub", scopes: ["admin"] }, { via: "page", trusted: true }, { via: "content-script" }]) {
        const r = await run({ ...REN, to: bad }, from);
        assert.deepEqual(r, { ok: false, error: { code: "unsupported", message: S.hub } }, JSON.stringify(from));
        const text = JSON.stringify(r);
        assert.equal(text.includes(A) || text.includes(B), false, `refusal before the name leaked it: ${text}`);
    }
    assert.deepEqual(calls, []);
    const w = await setup({ "a.txt": "A" });
    const before = await tree(w.agent);
    const srv = await w.server.rename(S1, "agent/a.txt", bad);
    assert.deepEqual(srv, { fail: "invalid", message: S.name });
    assert.equal(srv.message.includes(A) || srv.message.includes(B) || srv.message.includes("\u0007"), false, `files.rename refusal named the file: ${JSON.stringify(srv.message)}`);
    const serve = fsServer(() => w.reader.openChannel("files"));
    const transport = async (op, args) => {
        const r = await serve.call("exec-1", S1, op, args);
        if (r && typeof r === "object" && "code" in r) throw Object.assign(new Error(String(r.code)), { code: r.code });
        return r && typeof r === "object" && "ok" in r ? r.ok : undefined;
    };
    const mfs = mlFs(transport, { writes: true });
    try {
        const e = await mfs.rename("/files/agent/a.txt", `/files/${bad}`).then(() => null, (err) => err);
        assert.ok(e, "ml.fs rename accepted a refused name");
        assert.equal(e.code, "EINVAL");
        assert.equal(e.message, `EINVAL: ${NEW_NAME_SENTENCE}, rename`);
        assert.equal(e.message.includes(A) || e.message.includes(B) || e.message.includes("\u0007"), false, `ml.fs refusal named the file: ${JSON.stringify(e.message)}`);
        await pythonWire(w, async (ask) => {
            const b = await ask(1, "begin", []);
            assert.equal(b.code, "OK");
            const py = await ask(2, "rename", ["agent/a.txt", bad, b.json]);
            assert.equal(py.code, "EINVAL");
            assert.deepEqual(py.json, { message: `EINVAL: ${NEW_NAME_SENTENCE}` });
            assert.equal(py.json.message.includes(A) || py.json.message.includes(B) || py.json.message.includes("\u0007"), false, `Python wire refusal named the file: ${JSON.stringify(py.json)}`);
            assert.equal((await ask(3, "abortTx", [b.json])).code, "OK");
        });
        assert.deepEqual(await tree(w.agent), before);
        assert.deepEqual(w.commits, []);
    } finally {
        serve.end("exec-1");
    }
});

test("RED TEAM (files manage R6): the handler resolves each command's session from the worker's index and passes that session's hash, never another session's", T, async () => {
    const { run, calls } = handler({}, [S1, S2]);
    assert.equal((await run({ type: "files.delete", session: { runtime: "local", hash: S2 }, path: "agent/a.txt" })).ok, true);
    assert.equal((await run({ type: "files.rename", session: { runtime: "local", hash: S1 }, from: "agent/a.txt", to: "agent/b.txt" })).ok, true);
    assert.deepEqual(calls, [["delete", S2, "agent/a.txt"], ["rename", S1, "agent/a.txt", "agent/b.txt"]]);
});

// --- whole or nothing: racing changes and failed commits leave the tree as it was (row 7) ---

test("RED TEAM (files manage R7): a folder deleted while a child keeps appearing is refused whole, leaving every original file and each late child; one late child still goes whole with no partial removal", T, async () => {
    const files = { "a.txt": "A", "d/x.txt": "X", "d/e/y.txt": "Y", "e.txt": "E" };
    const entries = [hide("/files/agent/d/e/y.txt")];
    // One late child: the retry takes the folder whole, hidden file included.
    const once = await setup(files, { entries });
    let injected = 0;
    once.beforeCommit = async (s, ops, o) => {
        if (o?.removeHidden === true && s === S1 && injected++ === 0) {
            await once.realCommit(s, [{ op: "put", path: "d/late.txt", data: new Blob(["L"]) }], { hidden: () => false });
        }
    };
    assert.deepEqual(await once.server.remove(S1, "agent/d"), { ok: { files: 3, folders: 2, hidden: 1 }, told: { change: "delete", path: "agent/d", folder: true } });
    assert.deepEqual(await tree(once.agent), ["a.txt", "e.txt"]);
    assert.deepEqual(once.commits, [S1]);
    // A child appearing on every attempt: refused, with every original file and every late child still there, nothing partly removed.
    const always = await setup(files, { entries });
    const before = await tree(always.agent);
    let n = 0;
    always.beforeCommit = async (s, ops, o) => {
        if (o?.removeHidden === true && s === S1) {
            const i = n++;
            await always.realCommit(s, [{ op: "put", path: `d/late${i}.txt`, data: new Blob([`L${i}`]) }], { hidden: () => false });
        }
    };
    assert.deepEqual(await always.server.remove(S1, "agent/d"), { fail: "conflict", message: S.changed });
    assert.ok(n >= 2, `the delete did not retry with late children (${n} injected)`);
    const late = Array.from({ length: n }, (_, i) => `d/late${i}.txt`);
    assert.deepEqual(await tree(always.agent), [...before, ...late].sort());
    assert.equal(await text(always.agent, "d/e/y.txt"), "Y");
    assert.equal(hiddenOf(always.entries, "/files/agent/d/e/y.txt"), true);
    assert.deepEqual(always.commits, []);
});

test("RED TEAM (files manage R7): a file or folder that appears at a rename's destination between check and commit refuses the rename and leaves source and late target as they were", T, async () => {
    for (const late of [{ op: "put", path: "c.txt", data: new Blob(["LATE"]) }, { op: "mkdir", path: "c.txt" }]) {
        const w = await setup({ "a.txt": "A", "b.txt": "B" });
        let injected = false;
        w.beforeCommit = async (s, ops, o) => {
            if (!injected && ops.some((x) => x.op === "rename")) {
                injected = true;
                await w.realCommit(s, [late], { hidden: () => false });
            }
        };
        assert.deepEqual(await w.server.rename(S1, "agent/a.txt", "agent/c.txt"), { fail: "conflict", message: S.taken }, late.op);
        assert.equal(await text(w.agent, "a.txt"), "A", late.op);
        assert.equal(await text(w.agent, "b.txt"), "B", late.op);
        assert.equal((await w.agent.node(S1, "c.txt")).kind, late.op === "put" ? "file" : "dir", late.op);
        if (late.op === "put") assert.equal(await text(w.agent, "c.txt"), "LATE");
        assert.deepEqual(await tree(w.agent), late.op === "put" ? ["a.txt", "b.txt", "c.txt"] : ["a.txt", "b.txt", "c.txt/"], late.op);
        assert.deepEqual(w.commits, []);
    }
});

test("RED TEAM (files manage R7): a commit that throws leaves the tree exactly as it was for delete and rename", T, async () => {
    for (const [name, call] of [["delete", (w) => w.server.remove(S1, "agent/a.txt")], ["rename", (w) => w.server.rename(S1, "agent/a.txt", "agent/c.txt")]]) {
        const w = await setup({ "a.txt": "A", "b.txt": "B" });
        const before = await tree(w.agent);
        w.failCommit = new Error("store exploded");
        assert.deepEqual(await call(w), { fail: "unavailable", message: S.unavailable }, name);
        assert.deepEqual(await tree(w.agent), before, name);
        assert.equal(await text(w.agent, "a.txt"), "A", name);
        assert.deepEqual(w.commits, [], name);
    }
});

test("RED TEAM (files manage R7): a store commit whose later op fails applies none of its earlier puts, unlinks or renames", T, async () => {
    const w = await setup({ "a.txt": "A", "b.txt": "B", "d/x.txt": "X" });
    const before = await tree(w.agent);
    const hidden = () => false;
    await assert.rejects(w.agent.commit(S1, [
        { op: "put", path: "partial.txt", data: new Blob(["P"]) },
        { op: "rename", from: "b.txt", to: "b2.txt" },
        { op: "put", path: "a.txt/under", data: new Blob(["bad"]) },
    ], { hidden }), { code: "ENOTDIR" });
    assert.deepEqual(await tree(w.agent), before);
    assert.equal(await text(w.agent, "a.txt"), "A");
    assert.equal(await text(w.agent, "b.txt"), "B");
    await assert.rejects(w.agent.commit(S1, [
        { op: "unlink", path: "a.txt" },
        { op: "unlink", path: "missing.txt" },
    ], { hidden }), { code: "ENOENT" });
    assert.deepEqual(await tree(w.agent), before);
    assert.equal(await text(w.agent, "a.txt"), "A");
});

test("RED TEAM (files manage R7): a successful rename keeps the source bytes and removes the source only then, and a rename onto a file holding restorable secrets is a conflict and never a put and delete", T, async () => {
    const w = await setup({ "a.txt": "A", "b.txt": "B" });
    assert.deepEqual(await w.server.rename(S1, "agent/a.txt", "agent/c.txt"), { ok: {}, told: { change: "rename", from: "agent/a.txt", to: "agent/c.txt" } });
    assert.equal(await text(w.agent, "c.txt"), "A");
    assert.equal(await w.agent.node(S1, "a.txt"), null);
    assert.deepEqual(await tree(w.agent), ["b.txt", "c.txt"]);
    assert.deepEqual(w.commits, [S1]);
    assert.deepEqual(await w.server.rename(S1, "agent/c.txt", "agent/b.txt"), { fail: "conflict", message: S.taken });
    assert.equal(await text(w.agent, "c.txt"), "A");
    assert.equal(await text(w.agent, "b.txt"), "B");
    assert.deepEqual(await tree(w.agent), ["b.txt", "c.txt"]);
    assert.deepEqual(w.commits, [S1]);
    // A rename whose target holds bytes the source's fake could restore is the store's EEXIST, never a put plus an unlink.
    const secret = fresh(24);
    const fake = `fake-${fresh(24)}`;
    const marker = `[secret:${fresh(6)}]`;
    const forms = [{ find: secret, put: marker, fake }];
    const s = await setup({ "real.txt": `k=${secret}`, "copy.txt": `k=${fake}` }, { forms });
    const before = await tree(s.agent);
    assert.deepEqual(await s.server.rename(S1, "agent/copy.txt", "agent/real.txt"), { fail: "conflict", message: S.taken });
    assert.equal(await text(s.agent, "real.txt"), `k=${secret}`);
    assert.equal(await text(s.agent, "copy.txt"), `k=${fake}`);
    assert.deepEqual(await tree(s.agent), before);
    assert.deepEqual(s.commits, []);
    const attempted = s.optsSeen.at(-1);
    assert.deepEqual(attempted.ops, [{ op: "rename", from: "copy.txt", to: "real.txt", noReplace: true }]);
    assert.equal(attempted.ops.some((o) => o.op === "put" || o.op === "unlink"), false);
});

// --- removeHidden belongs to the person's delete alone (the coordinator's extra row) ---

/** A fresh store with files the hidden predicate below hides, and no wrapper on commit. */
async function directStore() {
    const agent = new AgentFiles({ idb: new IDBFactory(), dbName: "t" });
    await agent.commit(S1, [
        { op: "mkdir", path: "d" }, { op: "mkdir", path: "hid" }, { op: "mkdir", path: "emptyhid" }, { op: "mkdir", path: "src" },
        { op: "put", path: "a.txt", data: new Blob(["A"]) },
        { op: "put", path: "b.txt", data: new Blob(["B"]) },
        { op: "put", path: "d/x.txt", data: new Blob(["X"]) },
        { op: "put", path: "hid/f.txt", data: new Blob(["HF"]) },
        { op: "put", path: "src/s.txt", data: new Blob(["S"]) },
    ], { hidden: () => false });
    const pred = (p) => p === "a.txt" || p === "hid" || p.startsWith("hid/") || p === "emptyhid" || p === "d/x.txt" || p === "dest/s.txt" || p === "landing.txt";
    return { agent, pred, before: await tree(agent) };
}

test("RED TEAM (files manage removeHidden): the hidden predicate stays in force for put, mkdir, rename and copyOf at a commit, with or without removeHidden; removeHidden only lets unlink and rmdir pass", T, async () => {
    const { agent, pred, before } = await directStore();
    const refuses = (op, opts) => assert.rejects(agent.commit(S1, [op], opts), { code: "EACCES" }, JSON.stringify(op));
    const nonRemovals = [
        { op: "put", path: "a.txt", data: new Blob(["new A"]) },
        { op: "put", path: "landing.txt", data: new Blob(["L"]) },
        { op: "put", path: "copy.txt", data: new Blob(["C"]), copyOf: "hid/f.txt" },
        { op: "mkdir", path: "hid/newdir" },
        { op: "rename", from: "a.txt", to: "c.txt" },
        { op: "rename", from: "b.txt", to: "hid/b.txt" },
        { op: "rename", from: "b.txt", to: "landing.txt" },
        { op: "rename", from: "hid", to: "shown" },
        { op: "rename", from: "d", to: "d2" },
        { op: "rename", from: "src", to: "dest" },
    ];
    const removals = [
        { op: "unlink", path: "a.txt" },
        { op: "unlink", path: "hid/f.txt" },
        { op: "rmdir", path: "hid" },
        { op: "rmdir", path: "emptyhid" },
    ];
    for (const op of [...nonRemovals, ...removals]) await refuses(op, { hidden: pred });
    assert.deepEqual(await tree(agent), before);
    for (const op of nonRemovals) await refuses(op, { hidden: pred, removeHidden: true });
    assert.deepEqual(await tree(agent), before);
    // Positive controls: the same option does let the person's delete remove hidden files and folders.
    await agent.commit(S1, [
        { op: "unlink", path: "a.txt" },
        { op: "unlink", path: "hid/f.txt" },
        { op: "rmdir", path: "hid" },
        { op: "rmdir", path: "emptyhid" },
    ], { hidden: pred, removeHidden: true });
    assert.deepEqual(await tree(agent), ["b.txt", "d/", "d/x.txt", "src/", "src/s.txt"]);
});

test("RED TEAM (files manage removeHidden): openPersonChannel is the one channel with removeTree, and only its delete passes removeHidden: true to the store", T, async () => {
    const w = await setup({ "a.txt": "A", "d/x.txt": "X", "d/hid.txt": "H", "d/e/y.txt": "Y" }, { entries: [hide("/files/agent/d/hid.txt")] });
    assert.equal(w.reader.openChannel("files").removeTree, undefined);
    const person = w.reader.openPersonChannel();
    assert.equal(typeof person.removeTree, "function");
    person.setSession(S1);
    const gone = await person.removeTree("agent/d");
    person.dispose();
    assert.deepEqual(gone, { files: 3, folders: 2, hidden: 1, kind: "dir" });
    assert.deepEqual(await tree(w.agent), ["a.txt"]);
    assert.equal(w.optsSeen.length, 1);
    const last = w.optsSeen[0];
    assert.equal(last.session, S1);
    assert.equal(last.hasRemoveHidden, true);
    assert.equal(last.removeHidden, true);
    assert.deepEqual([...new Set(last.ops.map((o) => o.op))].sort(), ["rmdir", "unlink"]);
});

test("RED TEAM (files manage removeHidden): the worker ignores an extra removeHidden on either command and the relay sends and passes on only the command's own fields", T, async () => {
    const { run, calls } = handler();
    assert.deepEqual(await run({ ...DEL, removeHidden: true }), { ok: true, data: { files: 1, folders: 0, hidden: 0 } });
    assert.deepEqual(await run({ ...REN, removeHidden: true }), { ok: true, data: {} });
    assert.deepEqual(calls, [["delete", HASH, "agent/a.txt"], ["rename", HASH, "agent/a.txt", "agent/b.txt"]]);
    const sent = [];
    const to = (answer) => ({ send: async (m) => { sent.push(m); return answer; } });
    assert.deepEqual(await deleteSessionFile(HASH, "agent/a.txt", to({
        ok: { files: 1, folders: 2, hidden: 3, removeHidden: true, path: "agent/a.txt" },
        told: { change: "delete", path: "agent/a.txt", folder: false },
    })), { ok: { files: 1, folders: 2, hidden: 3 } });
    assert.deepEqual(await renameSessionFile(HASH, "agent/a.txt", "agent/b.txt", to({ ok: { removeHidden: true } })), { ok: {} });
    assert.deepEqual(sent, [
        { type: "FILES_DELETE", path: "agent/a.txt", session: HASH },
        { type: "FILES_RENAME", from: "agent/a.txt", to: "agent/b.txt", session: HASH },
    ]);
    for (const m of sent) {
        assert.equal("removeHidden" in m, false);
        assert.equal("op" in m, false);
        assert.equal(Object.keys(m).some((k) => /removeHidden|option|opts/i.test(k)), false);
    }
});

test("RED TEAM (files manage removeHidden): fsServer and ml.fs cannot name removeTree, and extra arguments to rename or commitTx carry no removeHidden into the store", T, async () => {
    const w = await setup({ "a.txt": "A", "hid.txt": "H" }, { entries: [hide("/files/agent/hid.txt")] });
    const serve = fsServer(() => w.reader.openChannel("files"));
    assert.deepEqual(await serve.call("exec-1", S1, "removeTree", ["agent/hid.txt"]), { code: "EINVAL" });
    assert.deepEqual(await serve.call("exec-1", S1, "removeHidden", ["agent/hid.txt"]), { code: "EINVAL" });
    const begun = await serve.call("exec-1", S1, "begin", []);
    const txn = begun.ok;
    assert.equal(typeof txn, "number");
    assert.deepEqual(await serve.call("exec-1", S1, "unlink", ["agent/hid.txt", txn, { removeHidden: true }]), { code: "EACCES" });
    assert.deepEqual(await serve.call("exec-1", S1, "rename", ["agent/hid.txt", "agent/c.txt", txn, { removeHidden: true }]), { code: "EACCES" });
    assert.deepEqual(await serve.call("exec-1", S1, "rename", ["agent/a.txt", "agent/c.txt", txn, { removeHidden: true }]), { ok: null });
    assert.deepEqual(await serve.call("exec-1", S1, "commitTx", [txn, { removeHidden: true }]), { ok: null });
    assert.deepEqual(await tree(w.agent), ["c.txt", "hid.txt"]);
    assert.equal(await text(w.agent, "c.txt"), "A");
    assert.equal(await text(w.agent, "hid.txt"), "H");
    assert.equal(hiddenOf(w.entries, "/files/agent/hid.txt"), true);
    assert.equal(w.optsSeen.length, 1);
    assert.equal(w.optsSeen[0].hasRemoveHidden, false);
    assert.deepEqual(w.optsSeen[0].ops, [{ op: "rename", from: "a.txt", to: "c.txt" }]);
    // ml.fs over the same server: no removeTree member, and the hidden file still refuses unlink and rename.
    const transport = async (op, args) => {
        const r = await serve.call("exec-2", S1, op, args);
        if (r && typeof r === "object" && "code" in r) throw Object.assign(new Error(String(r.code)), { code: r.code });
        return r && typeof r === "object" && "ok" in r ? r.ok : undefined;
    };
    const mfs = mlFs(transport, { writes: true });
    assert.equal("removeTree" in mfs, false);
    assert.equal(mfs.removeTree, undefined);
    assert.equal("removeHidden" in mfs, false);
    await assert.rejects(mfs.unlink("/files/agent/hid.txt"), (e) => e.code === "EACCES");
    await assert.rejects(mfs.rename("/files/agent/hid.txt", "/files/agent/hid2.txt"), (e) => e.code === "EACCES");
    assert.deepEqual(await tree(w.agent), ["c.txt", "hid.txt"]);
    assert.equal(await text(w.agent, "hid.txt"), "H");
    assert.equal(hiddenOf(w.entries, "/files/agent/hid.txt"), true);
    assert.equal(w.optsSeen.length, 1);
    serve.end("exec-1");
    serve.end("exec-2");
    assert.equal(serve.size(), 0);
});

test("RED TEAM (files manage removeHidden): a Python run's /files channel is the ordinary channel: removeTree and removeHidden are not listed ops, and a hidden unlink is refused EACCES", T, async () => {
    const w = await setup({ "a.txt": "A", "hid.txt": "H" }, { entries: [hide("/files/agent/hid.txt")] });
    const before = await tree(w.agent);
    setFilesReader(() => w.reader.openChannel("files"));
    const posted = [];
    const worker = { postMessage(m) { posted.push(m); } };
    const principal = `run:${S1}`;
    try {
        attachFiles(principal, worker);
        const shared = posted[0]?.filesShared;
        assert.ok(shared && shared.ctl instanceof SharedArrayBuffer && shared.data instanceof SharedArrayBuffer);
        const ctl = new Int32Array(shared.ctl), data = new Uint8Array(shared.data);
        const ask = async (id, op, args) => {
            assert.equal(filesMessage(principal, { filesReq: { id, op, args } }), true, op);
            for (let i = 0; i < 400 && Atomics.load(ctl, RESP_ID) !== id; i++) await new Promise((r) => setTimeout(r, 1));
            assert.equal(Atomics.load(ctl, RESP_ID), id, `${op} answered`);
            const status = Atomics.load(ctl, RESP_STATUS), len = Atomics.load(ctl, RESP_LEN);
            const body = len ? new TextDecoder().decode(data.slice(0, len)) : "";
            return { code: FS_CODES[status], json: body ? JSON.parse(body) : undefined };
        };
        const begun = await ask(1, "begin", []);
        assert.equal(begun.code, "OK");
        const txn = begun.json;
        assert.equal(typeof txn, "number");
        assert.equal((await ask(2, "unlink", ["agent/hid.txt", txn])).code, "EACCES");
        assert.equal((await ask(3, "rmdir", ["agent/hid.txt", txn])).code, "EACCES");
        assert.equal((await ask(4, "abortTx", [txn])).code, "OK");
        // removeTree and removeHidden are not listed: the handle consumes them, calls no channel member, and writes no reply.
        const keep = Atomics.load(ctl, RESP_ID);
        assert.equal(filesMessage(principal, { filesReq: { id: 5, op: "removeTree", args: ["agent/hid.txt"] } }), true);
        assert.equal(filesMessage(principal, { filesReq: { id: 5, op: "removeHidden", args: ["agent/hid.txt"] } }), true);
        await new Promise((r) => setTimeout(r, 20));
        assert.equal(Atomics.load(ctl, RESP_ID), keep);
        assert.deepEqual(await tree(w.agent), before);
        assert.equal(await text(w.agent, "hid.txt"), "H");
        assert.equal(hiddenOf(w.entries, "/files/agent/hid.txt"), true);
        assert.deepEqual(w.optsSeen, []);
        // Positive control: a shown file unlinked through the same channel lands at commit without removeHidden.
        const b2 = await ask(6, "begin", []);
        const t2 = b2.json;
        assert.equal((await ask(7, "unlink", ["agent/a.txt", t2])).code, "OK");
        assert.equal((await ask(8, "commitTx", [t2])).code, "OK");
        assert.deepEqual(await tree(w.agent), ["hid.txt"]);
        assert.equal(w.optsSeen.at(-1).hasRemoveHidden, false);
    } finally {
        detachFiles(principal);
        setFilesReader(null);
    }
});

// --- the offscreen listener answers the service worker only (row 2) ---

const listeners = [];
const sentOut = [];
globalThis.Worker = class { postMessage() {} terminate() {} };
globalThis.chrome = {
    runtime: {
        id: "test",
        getURL: (p) => `chrome-extension://test/${p}`,
        onMessage: { addListener: (fn) => listeners.push(fn) },
        sendMessage: (m) => { sentOut.push(m); return Promise.resolve(undefined); },
    },
};
await import("../src/offscreen.ts");

test("RED TEAM (files manage R2): the offscreen listener ignores FILES_DELETE and FILES_RENAME from a tab, another extension or a bare sender, and answers the service worker's own message", T, async () => {
    assert.ok(listeners.length > 0, "the offscreen listener registered");
    const msgs = [
        { type: "FILES_DELETE", session: S1, path: "agent/a.txt" },
        { type: "FILES_RENAME", session: S1, from: "agent/a.txt", to: "agent/b.txt" },
    ];
    for (const sender of [
        { id: "test", tab: { id: 7 } },
        { id: "other-extension" },
        { tab: { id: 7 } },
        {},
        { id: "test", url: "chrome-extension://test/sidebar.html", tab: { id: 7 } },
        { id: "test", tab: { id: 0 } },
    ]) {
        for (const msg of msgs) {
            sentOut.length = 0;
            let answered = false;
            for (const fn of listeners) {
                const r = fn(msg, sender, () => { answered = true; });
                assert.notEqual(r, true, `no async channel kept open for ${JSON.stringify(sender)} (${msg.type})`);
            }
            await new Promise((r) => setTimeout(r, 5));
            assert.equal(answered, false, `no answer to ${JSON.stringify(sender)} (${msg.type})`);
            assert.deepEqual(sentOut, [], `a forged sender made the offscreen document send (${msg.type})`);
        }
    }
    // Positive control: the service worker's own message keeps the channel open and answers with the fixed path sentence
    // (an invalid path is refused before any channel or store is touched).
    for (const msg of [
        { type: "FILES_DELETE", session: S1, path: "not-an-agent-path" },
        { type: "FILES_RENAME", session: S1, from: "not-an-agent-path", to: "agent/b.txt" },
    ]) {
        let answer;
        const kept = listeners.map((fn) => fn(msg, { id: "test" }, (a) => { answer = a; }));
        assert.ok(kept.includes(true), `the service worker's own ${msg.type} keeps the channel open`);
        for (let i = 0; i < 200 && answer === undefined; i++) await new Promise((r) => setTimeout(r, 1));
        assert.deepEqual(answer, { fail: "invalid", message: S.path }, msg.type);
    }
});
