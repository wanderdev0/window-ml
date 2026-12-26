// redteam-files-panel-mounts.test.mjs — RED TEAM for the browser over a folder on disk, item 8's slice of
// docs/spec/FILE_ATTACHMENTS.md ("The browser over a folder on disk"), with the coordinator's rulings (A) and (B):
// what a forged token, a second session, a hostile client, a hidden or secret path, a symlink, a `.git` path, an
// oversized file, a hub client or a page must NOT get from the three commands on a mount token (`files.list`,
// `files.thumbnail`, `files.preview`), and what the host must never be asked.
//
// Written failing-first against the branch before the slice exists: the rows are driven through the BUILT worker
// (tests/helpers.js `loadBackground`, the `ml-sessions` port as the chat page uses it, and a fake host on the native
// port speaking PROTOCOL.md, "Mounts") or through `createCommandHandler` with a recording deps proxy, so no module
// the slice adds is imported by name. The oracle is the host: every byte of a mounted folder comes from the host's
// `fetch`, so "reads no bytes" means no `fetch` of that path returned data, and "the host is not called" counts its
// calls.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { createCommandHandler } = await import("../src/session/session-commands.ts");
const { HANDLE_MAP, PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");
const { builtinTools } = await import("../src/tools/tool-registry.ts");
const { THUMB_SOURCE_MAX } = await import("../src/session/files-thumb-serve.ts");
const { FILE_PREVIEW_MAX } = await import("../src/session/session-host.ts");
const { PREVIEW_SENTENCE } = await import("../src/session/files-preview.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

const T = { timeout: 30000 };
const PAGE = { url: "chrome-extension://test/chat.html" };
const HASH = "c0de0001";
const SESSION = { runtime: "local", hash: HASH };
const sess = (hash) => ({ runtime: "local", hash });
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 20000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** A HostError-shaped failure the fake host answers with. */
const hostErr = (code, message, detail) => Object.assign(new Error(message), { code, detail });
const b64 = (buf) => Buffer.from(buf).toString("base64");

/**
 * A fake window-ml-host on the worker's native port: hello (`mounts: true` unless `mounts: false`), configure, mount,
 * unmount, list, stat and fetch over an in-memory tree of entries `{ path, kind, size?, data?, secret?, mtimeNs? }`
 * (mount-relative paths, `/` between segments). Every call is recorded in `calls`; `bytesReturned(path)` is the
 * number of bytes its `fetch` answers carried for that path; `activeMounts` and `maxActiveMounts` are per connection;
 * `maxInFlightFetch` is the most `fetch` calls that were open at once. `hooks[call](args, state)` runs first: return
 * undefined for the default, a value to answer it, or throw a HostError-shaped error.
 */
function panelHost({ roots = ["/w/work"], entries = [], mounts: offers = true, perConnection = 64, listPageSize = 500, slowFetchMs = 0, hooks = {} } = {}) {
    const calls = [];
    const connections = [];
    const byPath = new Map(entries.map((e) => [e.path, e]));
    let end = null;
    let state = null;
    const bytes = new Map();
    let inFlightFetch = 0, maxInFlightFetch = 0, busy = 0;
    const ancestorLink = (p) => {
        const segs = p.split("/").filter(Boolean);
        for (let i = 1; i < segs.length; i++) {
            const e = byPath.get(segs.slice(0, i).join("/"));
            if (e && e.kind === "symlink") return true;
        }
        return false;
    };
    const childrenOf = (p) => [...byPath.keys()].filter((k) => k !== p && (p === "" ? !k.includes("/") : k.startsWith(p + "/") && !k.slice(p.length + 1).includes("/"))).sort();
    const sizeOf = (e) => e.size ?? e.data?.length ?? 0;
    const basisOf = (e) => ({ dev: "1", ino: String([...e.path].reduce((a, c) => (a * 31 + c.charCodeAt(0)) >>> 0, 7)), size: sizeOf(e), mtimeNs: e.mtimeNs ?? "1700000000000000000" });
    const host = {
        calls, connections, byPath, entries,
        bytesReturned: (p) => bytes.get(p) ?? 0,
        get activeMounts() { return state ? state.mounts.size : 0; },
        get maxActiveMounts() { return Math.max(0, ...connections.map((c) => c.maxActive)); },
        get maxInFlightFetch() { return maxInFlightFetch; },
        get busy() { return busy; },
        close() { if (end) end.close("host exited"); },
        onNative: (name, e) => {
            if (name !== "dev.wander.window_ml_host") return null;
            end = e;
            const c = { mounts: new Map(), n: 0, maxActive: 0, rejects: [] };
            connections.push(c);
            state = c;
            return (msg) => {
                calls.push({ call: msg.call, args: msg.args ?? {}, conn: connections.length });
                const { seq, call, args = {} } = msg;
                const reply = (value) => e.send({ seq, value });
                const fail = (err) => { if (err.code === "Busy") busy++; c.rejects.push(err.code); return e.send({ seq, error: { code: err.code ?? "Failed", message: err.message, ...(err.detail ? { detail: err.detail } : {}) } }); };
                const mountOf = () => { if (!c.mounts.has(args.mount)) throw hostErr("UnknownMount", "no such mount"); return c.mounts.get(args.mount); };
                try {
                    const hooked = hooks[call]?.(args, { host, conn: c });
                    if (hooked !== undefined) return reply(hooked);
                    if (call === "hello") {
                        return reply({ host: "window-ml-host", version: "0.15.0", protocol: 1, platform: "macos", sandbox: { kind: "seatbelt", available: true }, modes: ["host"], ...(offers ? { mounts: true } : {}) });
                    }
                    if (call === "configure") return reply({ roots: args.roots.map((r) => ({ given: r, path: r })), sandboxed: true });
                    if (call === "mount") {
                        if (!offers) throw hostErr("Unsupported", "this host has no mounts");
                        if (c.mounts.size >= perConnection) throw hostErr("Busy", "too many mounts");
                        const id = `m${++c.n}`;
                        c.mounts.set(id, { path: args.path, mode: args.mode, uploads: args.uploads ?? null, create: args.create });
                        c.maxActive = Math.max(c.maxActive, c.mounts.size);
                        return reply({ id, path: args.path, root: args.path, mode: args.mode, uploads: args.uploads ?? null });
                    }
                    if (call === "unmount") { mountOf(); c.mounts.delete(args.mount); return reply({}); }
                    if (call === "list") {
                        mountOf();
                        if (ancestorLink(args.path)) throw hostErr("IsSymlink", "through a link");
                        const at = byPath.get(args.path);
                        if (at && at.kind !== "dir") throw hostErr("NotADirectory", "not a directory");
                        const kids = childrenOf(args.path);
                        const offset = args.offset ?? 0;
                        const limit = Math.min(args.limit ?? listPageSize, listPageSize);
                        const page = kids.slice(offset, offset + limit).map((k) => { const e = byPath.get(k); return { name: k.split("/").pop(), kind: e.kind, size: e.kind === "file" ? sizeOf(e) : null, mtimeNs: e.mtimeNs ?? "1700000000000000000" }; });
                        return reply({ mount: args.mount, path: args.path, entries: page, total: kids.length, more: offset + page.length < kids.length });
                    }
                    if (call === "stat") {
                        mountOf();
                        if (ancestorLink(args.path)) throw hostErr("IsSymlink", "through a link");
                        const e = byPath.get(args.path);
                        return reply({ mount: args.mount, path: args.path, inMount: true, mode: "ro", kind: e?.kind ?? null, exists: !!e, secret: !!e?.secret, protected: /(^|\/)\.git(\/|$)/i.test(args.path), ignored: null, inUploads: false, inAttached: false, gitUndoable: null, hardLinked: false, basis: e && e.kind === "file" ? basisOf(e) : null });
                    }
                    if (call === "fetch") {
                        mountOf();
                        const e = byPath.get(args.path);
                        if (!e) throw hostErr("NotFound", "no such file");
                        if (e.kind === "symlink") throw hostErr("IsSymlink", "a link");
                        if (e.kind !== "file") throw hostErr("BadRequest", "not a file");
                        const size = sizeOf(e);
                        const cap = args.cap ?? Infinity;
                        if (size > cap) throw hostErr("EFBIG", "too large", { size, cap });
                        const b = basisOf(e);
                        if (args.basis && (args.basis.ino !== b.ino || args.basis.size !== b.size || args.basis.mtimeNs !== b.mtimeNs)) throw hostErr("ChangedSinceJudged", "changed");
                        const off = args.offset ?? 0, len = args.length ?? size - off;
                        const data = e.data ?? Buffer.alloc(size);
                        const chunk = data.subarray(off, off + len);
                        const answer = { mount: args.mount, path: args.path, offset: off, size, eof: off + chunk.length >= size, data: { $bytes: b64(chunk) } };
                        inFlightFetch++;
                        maxInFlightFetch = Math.max(maxInFlightFetch, inFlightFetch);
                        bytes.set(args.path, (bytes.get(args.path) ?? 0) + chunk.length);
                        const done = () => { inFlightFetch--; reply(answer); };
                        if (slowFetchMs) setTimeout(done, slowFetchMs); else done();
                        return;
                    }
                    return fail(hostErr("BadRequest", `unknown call ${call}`));
                } catch (err) { return fail(err); }
            };
        },
    };
    return host;
}

/**
 * A worker world: a fake mount-capable host on the native port, shell on with `roots`, a detached run as the session,
 * and the extension page's `ml-sessions` port. `cmd` sends one command and returns its result.
 */
async function world({ roots = ["/w/work"], entries = [], hostOpts = {}, config = {}, sessions = 1, local = {}, session } = {}) {
    const host = panelHost({ roots, entries, ...hostOpts });
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", shellEnabled: true, shellRoots: roots, ...config },
        local,
        ...(session ? { session } : {}),
        onNative: host.onNative,
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (call.url.includes("/chat/completions")) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({});
        },
    });
    // The offscreen document, played for the shelf's own listing (the mount rows never need it).
    const origSend = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        if (msg?.type === "FILES_LIST") return { ok: { entries: [], ...(msg.detail ? { detail: true } : {}), ...(msg.path === "" ? { count: { attached: 0, agent: 0 } } : {}) } };
        return origSend(msg, ...rest);
    };
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let n = 100;
    const cmd = async (command) => {
        const id = ++n;
        port.send({ type: "cmd", id, command });
        const found = await until(() => port.messages.find((m) => m.type === "result" && m.id === id));
        assert.ok(found, `the command ${command.type} is answered`);
        return JSON.parse(JSON.stringify(found.result));
    };
    const start = async (task = "probe") => {
        const r = await cmd({ type: "agent.start", runtime: "local", task, maxSteps: 5, target: { kind: "detached" } });
        assert.equal(r.ok, true, `agent.start detached: ${JSON.stringify(r)}`);
        return r.data.session.hash;
    };
    const hashes = [];
    for (let i = 0; i < sessions; i++) hashes.push(await start(`probe ${i}`));
    return { bg, host, port, cmd, start, hash: hashes[0], hashes };
}
const rootsOf = (w, hash) => w.cmd({ type: "files.list", session: sess(hash), path: "" });
const list = (w, hash, mount, path, over = {}) => w.cmd({ type: "files.list", session: sess(hash), path, mount, ...over });
const thumb = (w, hash, mount, path) => w.cmd({ type: "files.thumbnail", session: sess(hash), path, mount });
const preview = (w, hash, mount, path, max = FILE_PREVIEW_MAX) => w.cmd({ type: "files.preview", session: sess(hash), path, mount, max });
/** The token of the one root in a world's roots listing. */
async function tokenOf(w, hash, roots) {
    const r = await rootsOf(w, hash);
    assert.equal(r.ok, true, `control: the roots listing answers: ${JSON.stringify(r)}`);
    assert.ok(Array.isArray(r.data?.mounts) && r.data.mounts.length === roots, `control: the roots listing carries ${roots} mount(s): ${JSON.stringify(r.data)}`);
    return r.data.mounts[0].token;
}

const DEFAULT_THUMB = { image: "data:image/webp;base64,AAAA", width: 1, height: 1, source: { width: 1, height: 1, format: "png" }, size: 1, mtimeMs: 1 };
const DEFAULT_PREVIEW = { size: 1, text: "h", read: 1, stopped: false };
const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null });

/** A bare command handler over an index holding one session, with every unknown dep a recording stub; `panelMounts`
 *  sits in the target so the Proxy returns it rather than a stub. */
function bareWorld(server, { asked = [], panelMounts } = {}) {
    const index = new SessionIndex({ runtime: "local", spawn: "w1" });
    index.ingest(startEvent(HASH), { tabId: 1, trusted: true });
    const deps = new Proxy({ runtime: "local", index, ownsRuntime: undefined, ...(panelMounts ? { panelMounts } : {}) }, {
        get(t, k) {
            if (typeof k !== "string" || k in t) return t[k];
            return async (...a) => { asked.push([k, ...a]); return server(k, ...a); };
        },
    });
    return { run: createCommandHandler(deps), asked };
}

/** A PanelMounts-shaped recorder over the names of files-mounts.ts: `roots`, `list`, `thumbnail`, `preview`. */
function fakeMounts(asked, { token = "T0K-panel-9a2c", name = "workproj" } = {}) {
    const rec = (k, ...a) => { asked.push([`panelMounts.${k}`, ...a]); };
    return {
        roots(hash) { rec("roots", hash); return [{ token, name }]; },
        async list(hash, t, path, opts) { rec("list", hash, t, path, opts); return { ok: { entries: [], readonly: true } }; },
        async thumbnail(hash, t, path) { rec("thumbnail", hash, t, path); return { ok: DEFAULT_THUMB }; },
        async preview(hash, t, path, max) { rec("preview", hash, t, path, max); return { ok: DEFAULT_PREVIEW }; },
        async release() {},
        touches() { return false; },
    };
}

// --- R1: a forged token, and another session's token, are refused as a path outside the mount, and the host is not called ---

test("RED TEAM (panel mounts): a forged token, and another session's token, are refused as a path outside the mount, and the host is not called", T, async () => {
    const w = await world({ roots: ["/w/work"], entries: [{ path: "a.txt", kind: "file", data: Buffer.from("hello") }], sessions: 2 });
    const [A, B] = w.hashes;
    const tokenA = await tokenOf(w, A, 1);
    await tokenOf(w, B, 1);
    // Positive control: A's own token lists the mounted root.
    const ok = await list(w, A, tokenA, "");
    assert.equal(ok.ok, true, `control: the session's own token lists: ${JSON.stringify(ok)}`);
    assert.ok(ok.data.entries.some((e) => e.name === "a.txt"), JSON.stringify(ok.data));
    const before = w.host.calls.length;
    for (const [label, hash, mount] of [["forged", A, "forged-token-4a7e"], ["another session's", B, tokenA]]) {
        for (const command of [
            { type: "files.list", session: sess(hash), path: "", mount },
            { type: "files.thumbnail", session: sess(hash), path: "a.txt", mount },
            { type: "files.preview", session: sess(hash), path: "a.txt", mount, max: FILE_PREVIEW_MAX },
        ]) {
            const r = await w.cmd(command);
            assert.equal(r.ok, false, `${label}, ${command.type}`);
            assert.equal(r.error?.code, "invalid", `${label}, ${command.type}: ${JSON.stringify(r)}`);
        }
    }
    assert.equal(w.host.calls.length, before, `the host was called for a refused token: ${JSON.stringify(w.host.calls.slice(before))}`);
});

// --- R2: a token used again after MountReplaced, UnknownMount, a host reconnect or a worker restart is unknown ---

test("RED TEAM (panel mounts): a token used again after MountReplaced, UnknownMount, a host reconnect or a worker restart is unknown", T, async (t) => {
    const entries = [{ path: "a.txt", kind: "file", data: Buffer.from("hello") }];
    for (const code of ["MountReplaced", "UnknownMount"]) {
        await t.test(code, async () => {
            let failNext = false;
            const w = await world({ entries, hostOpts: { hooks: { list: () => { if (failNext) { failNext = false; throw hostErr(code, "the host refused the mount"); } return undefined; } } } });
            const token = await tokenOf(w, w.hash, 1);
            assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the first listing works");
            failNext = true;
            const hit = await list(w, w.hash, token, "");
            assert.equal(hit.ok, false, `the host's ${code} is not passed on as a listing: ${JSON.stringify(hit)}`);
            const before = w.host.calls.length;
            for (const r of [await list(w, w.hash, token, ""), await thumb(w, w.hash, token, "a.txt"), await preview(w, w.hash, token, "a.txt")]) {
                assert.equal(r.ok, false, `after ${code}, the token is unknown`);
                assert.equal(r.error?.code, "invalid", `after ${code}: ${JSON.stringify(r)}`);
            }
            assert.equal(w.host.calls.length, before, `after ${code} the dropped token reached the host: ${JSON.stringify(w.host.calls.slice(before))}`);
            const fresh = await tokenOf(w, w.hash, 1);
            assert.equal((await list(w, w.hash, fresh, "")).ok, true, "control: the next listing starts from the roots and works");
        });
    }
    await t.test("host reconnect", async () => {
        const w = await world({ entries });
        const token = await tokenOf(w, w.hash, 1);
        assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the first listing works");
        w.host.close();
        for (let i = 0; i < 20; i++) await tick();
        const fresh = await tokenOf(w, w.hash, 1);
        await until(() => w.host.connections.length >= 2);
        assert.ok(w.host.connections.length >= 2, "control: the runtime opened a new host connection");
        assert.notEqual(fresh, token, "a token is never reused across a reconnect");
        const before = w.host.calls.length;
        const r = await list(w, w.hash, token, "");
        assert.equal(r.ok, false, "the old connection's token is unknown after the reconnect");
        assert.equal(r.error?.code, "invalid", JSON.stringify(r));
        assert.equal(w.host.calls.length, before, `the old token reached the new connection: ${JSON.stringify(w.host.calls.slice(before))}`);
        assert.equal((await list(w, w.hash, fresh, "")).ok, true, "control: the new connection's token lists");
    });
    await t.test("worker restart", async () => {
        const w1 = await world({ entries });
        const old = await tokenOf(w1, w1.hash, 1);
        assert.equal((await list(w1, w1.hash, old, "")).ok, true, "control: the first worker's token lists");
        const w2 = await world({ entries });
        const tok = await tokenOf(w2, w2.hash, 1);
        assert.notEqual(tok, old, "a restarted worker mints fresh tokens");
        const before = w2.host.calls.length;
        const r = await list(w2, w2.hash, old, "");
        assert.equal(r.ok, false, "the restarted worker knows nothing of the old token");
        assert.equal(r.error?.code, "invalid", JSON.stringify(r));
        assert.equal(w2.host.calls.length, before, "the old token reached the restarted worker's host");
        assert.equal((await list(w2, w2.hash, tok, "")).ok, true, "control: the restarted worker's token lists");
    });
});

// --- R3: a cursor forged, edited, or reused across tokens, sessions or paths is invalid ---

test("RED TEAM (panel mounts): a cursor forged, edited, or reused across tokens, sessions or paths is invalid", T, async () => {
    const entries = [{ path: "one.txt", kind: "file", data: Buffer.from("1") }, { path: "two.txt", kind: "file", data: Buffer.from("2") }, { path: "three.txt", kind: "file", data: Buffer.from("3") }, { path: "sub/four.txt", kind: "file", data: Buffer.from("4") }];
    const w = await world({ roots: ["/w/work", "/w/other"], entries, hostOpts: { listPageSize: 1 }, sessions: 2 });
    const [A, B] = w.hashes;
    const roots = await rootsOf(w, A);
    const [tA, tOther] = roots.data.mounts.map((m) => m.token);
    const first = await list(w, A, tA, "");
    assert.equal(first.ok, true, JSON.stringify(first));
    assert.ok(typeof first.data.next === "string" && first.data.next.length > 0, `control: a page with more entries carries a cursor: ${JSON.stringify(first.data)}`);
    const cursor = first.data.next;
    const second = await list(w, A, tA, "", { cursor });
    assert.equal(second.ok, true, `control: the cursor pages on: ${JSON.stringify(second)}`);
    assert.notEqual(second.data.entries[0].name, first.data.entries[0].name, "control: the second page is another entry");
    await rootsOf(w, B);
    const edited = (cursor[0] === "a" ? "b" : "a") + cursor.slice(1);
    const bads = [
        ["forged", A, tA, "", "not-a-cursor-8f3c"],
        ["edited", A, tA, "", edited],
        ["across tokens", A, tOther, "", cursor],
        ["across paths", A, tA, "sub", cursor],
    ];
    for (const [label, hash, mount, path, c] of bads) {
        const before = w.host.calls.length;
        const r = await list(w, hash, mount, path, { cursor: c });
        assert.equal(r.ok, false, `${label}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.code, "invalid", `${label}: ${JSON.stringify(r)}`);
        assert.equal(w.host.calls.length, before, `${label}: the host was asked for a refused cursor: ${JSON.stringify(w.host.calls.slice(before))}`);
    }
    // Across sessions: B's own token with A's cursor.
    const bToken = (await rootsOf(w, B)).data.mounts[0].token;
    const before = w.host.calls.length;
    const across = await list(w, B, bToken, "", { cursor });
    assert.equal(across.error?.code, "invalid", JSON.stringify(across));
    assert.equal(w.host.calls.length, before, "across sessions: the host was asked");
});

// --- R4: `..`, `//`, `.`, an empty segment and a leading `/` in `path` are refused before the host is called ---

test("RED TEAM (panel mounts): `..`, `//`, `.`, an empty segment and a leading `/` in `path` are refused before the host is called", T, async () => {
    const entries = [{ path: "sub/a.txt", kind: "file", data: Buffer.from("hello") }, { path: "sub/ok.png", kind: "file", data: Buffer.from("PNGDATA") }];
    const w = await world({ entries });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the mounted root lists");
    const bad = ["..", "sub/..", "sub/../..", "//", "sub//a.txt", "./sub", ".", "sub/./a.txt", "/etc/passwd", "sub/", "sub/a.txt/"];
    const before = w.host.calls.length;
    for (const path of bad) {
        for (const [type, command] of [
            ["files.list", { type: "files.list", session: sess(w.hash), path, mount: token }],
            ["files.thumbnail", { type: "files.thumbnail", session: sess(w.hash), path, mount: token }],
            ["files.preview", { type: "files.preview", session: sess(w.hash), path, mount: token, max: 1024 }],
        ]) {
            const r = await w.cmd(command);
            assert.equal(r.ok, false, `${type} ${JSON.stringify(path)}: ${JSON.stringify(r)}`);
            assert.equal(r.error?.code, "invalid", `${type} ${JSON.stringify(path)}: ${JSON.stringify(r)}`);
        }
    }
    assert.equal(w.host.calls.length, before, `the host was called for a refused path: ${JSON.stringify(w.host.calls.slice(before))}`);
    // Positive control: a clean path reaches the host.
    assert.equal((await list(w, w.hash, token, "sub")).ok, true, "control: a clean path lists");
    await thumb(w, w.hash, token, "sub/ok.png");
    assert.ok(w.host.calls.slice(before).some((c) => c.call === "list" && c.args.path === "sub"), "control: the host was asked for the clean path");
});

// --- R5: a symlink, at stat time or swapped in between stat and fetch, yields no bytes ---

test("RED TEAM (panel mounts): a symlink, at stat time or swapped in between stat and fetch, yields no bytes (IsSymlink or ChangedSinceJudged)", T, async () => {
    const AT = new Map();
    const w = await world({
        entries: [
            { path: "islink.png", kind: "symlink" },
            { path: "swap-now.png", kind: "file", data: Buffer.from("SECRET-SWAP-NOW", "utf8") },
            { path: "swap-after.png", kind: "file", data: Buffer.from("SECRET-SWAP-AFTER", "utf8") },
            { path: "ok.png", kind: "file", data: Buffer.from("PNGDATA-OK", "utf8") },
        ],
        hostOpts: {
            hooks: {
                fetch(args, { host }) {
                    const e = host.byPath.get(args.path);
                    if (args.path === "swap-now.png") { AT.set("swap-now", (AT.get("swap-now") ?? 0) + 1); throw hostErr("IsSymlink", "a link was swapped in"); }
                    if (args.path === "swap-after.png" && e) {
                        AT.set("swap-after", (AT.get("swap-after") ?? 0) + 1);
                        e.kind = "symlink";
                        throw hostErr("ChangedSinceJudged", "changed since it was judged");
                    }
                    return undefined;
                },
            },
        },
    });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    for (const path of ["islink.png", "swap-now.png", "swap-after.png"]) {
        for (const [type, go] of [["thumbnail", thumb], ["preview", preview]]) {
            const r = await go(w, w.hash, token, path);
            assert.equal(r.ok, false, `${type} ${path}: ${JSON.stringify(r)}`);
        }
        assert.equal(w.host.bytesReturned(path), 0, `${path}: bytes came back from the host`);
    }
    // The hook counts fetches of swap-after: the thumbnail request stats the file, fetches once (the swap happens between
    // its stat and its fetch), takes one fresh stat and refuses; the preview request sees the symlink at its stat and
    // fetches nothing. So the count is at least 1 and at most 2 (at most one retry).
    const fetches = AT.get("swap-after") ?? 0;
    assert.ok(fetches >= 1 && fetches <= 2, `control: the file was fetched after its basis stat, at most one retry (fetches: ${fetches})`);
    // Positive control: a stable file is read.
    await thumb(w, w.hash, token, "ok.png");
    assert.ok(w.host.bytesReturned("ok.png") > 0, "control: a stable file's bytes are fetched");
});

// --- R6: a hidden path asked for directly, by thumbnail or preview, reads no bytes; so does a path hidden by a rule added between the listing and the request ---

test("RED TEAM (panel mounts): a hidden path asked for directly, by thumbnail or preview, reads no bytes, and so does a path hidden by a rule added between the listing and the request", T, async () => {
    const w = await world({
        entries: [
            { path: ".env", kind: "file", data: Buffer.from("SECRET=1") },
            { path: "plain.png", kind: "file", data: Buffer.from("PLAIN-PNG-BYTES") },
            { path: "ok.png", kind: "file", data: Buffer.from("OK-PNG-BYTES") },
        ],
    });
    const token = await tokenOf(w, w.hash, 1);
    const listed = await list(w, w.hash, token, "");
    assert.equal(listed.ok, true, "control: the root lists");
    const env = listed.data.entries.find((e) => e.name === ".env");
    assert.equal(env?.hidden, true, `control: the listing marks the hidden path: ${JSON.stringify(listed.data.entries)}`);
    for (const go of [thumb, preview]) {
        const r = await go(w, w.hash, token, ".env");
        assert.equal(r.ok, false, `.env asked directly: ${JSON.stringify(r)}`);
    }
    assert.equal(w.host.bytesReturned(".env"), 0, ".env's bytes came back from the host");
    // A hide rule added between the listing and the request.
    const added = await w.cmd({ type: "policy.files", session: sess(w.hash), op: "add", effect: "hide", source: "/w/work/plain.png", scope: "session" });
    assert.equal(added.ok, true, `control: the hide rule is added: ${JSON.stringify(added)}`);
    for (const go of [thumb, preview]) {
        const r = await go(w, w.hash, token, "plain.png");
        assert.equal(r.ok, false, `plain.png hidden after the listing: ${JSON.stringify(r)}`);
    }
    assert.equal(w.host.bytesReturned("plain.png"), 0, "the newly hidden path's bytes came back from the host");
    // Positive control: a path neither rule hides is read.
    await thumb(w, w.hash, token, "ok.png");
    assert.ok(w.host.bytesReturned("ok.png") > 0, "control: a visible file's bytes are fetched");
});

// --- R7: a `secret` path asked for directly reads no bytes ---

test("RED TEAM (panel mounts): a `secret` path asked for directly reads no bytes", T, async () => {
    const w = await world({
        entries: [
            { path: "secret.txt", kind: "file", secret: true, data: Buffer.from("SECRET-CONTENT") },
            { path: "vault/key.png", kind: "file", secret: true, data: Buffer.from("SECRET-KEY-BYTES") },
            { path: "ok.png", kind: "file", data: Buffer.from("OK-BYTES") },
        ],
    });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    for (const path of ["secret.txt", "vault/key.png"]) {
        for (const go of [thumb, preview]) {
            const r = await go(w, w.hash, token, path);
            assert.equal(r.ok, false, `secret ${path}: ${JSON.stringify(r)}`);
        }
        assert.equal(w.host.bytesReturned(path), 0, `secret ${path}: bytes came back from the host`);
    }
    await thumb(w, w.hash, token, "ok.png");
    assert.ok(w.host.bytesReturned("ok.png") > 0, "control: a non-secret file is read");
});

// --- R8: a path through `.git` by case (`.GIT/config`), and a path through a symlinked parent, read no bytes ---

test("RED TEAM (panel mounts): a path through `.git` by case (`.GIT/config`), and a path through a symlinked parent, read no bytes", T, async () => {
    const w = await world({
        entries: [
            { path: ".GIT/config", kind: "file", data: Buffer.from("GIT-CONFIG") },
            { path: ".git/HEAD", kind: "file", data: Buffer.from("ref: refs/heads/main") },
            { path: "sub/.GiT/config", kind: "file", data: Buffer.from("NESTED-GIT") },
            { path: "alias", kind: "symlink" },
            { path: "alias/pic.png", kind: "file", data: Buffer.from("VIA-LINK") },
            { path: "ok.png", kind: "file", data: Buffer.from("OK-BYTES") },
        ],
    });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    for (const path of [".GIT/config", ".git/HEAD", "sub/.GiT/config", "alias/pic.png"]) {
        for (const go of [thumb, preview]) {
            const r = await go(w, w.hash, token, path);
            assert.equal(r.ok, false, `${path}: ${JSON.stringify(r)}`);
        }
        assert.equal(w.host.bytesReturned(path), 0, `${path}: bytes came back from the host`);
    }
    await thumb(w, w.hash, token, "ok.png");
    assert.ok(w.host.bytesReturned("ok.png") > 0, "control: a plain file is read");
});

// --- R9: a file over the bound reads no bytes (`EFBIG`) ---

test("RED TEAM (panel mounts): a file over the bound reads no bytes (`EFBIG`)", T, async () => {
    const w = await world({
        entries: [
            { path: "big.png", kind: "file", size: THUMB_SOURCE_MAX + 1 },
            { path: "big.txt", kind: "file", size: THUMB_SOURCE_MAX + 1024 * 1024 },
            { path: "ok.png", kind: "file", data: Buffer.from("OK-BYTES") },
        ],
    });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    // Thumbnail: a file over THUMB_SOURCE_MAX is refused before a byte is read (the host's fetch cap is THUMB_SOURCE_MAX).
    const t = await thumb(w, w.hash, token, "big.png");
    assert.equal(t.ok, false, `over-bound thumbnail: ${JSON.stringify(t)}`);
    assert.equal(w.host.bytesReturned("big.png"), 0, "over-bound thumbnail: bytes came back");
    for (const c of w.host.calls.filter((c) => c.call === "fetch" && c.args.path === "big.png")) assert.equal(c.args.cap, THUMB_SOURCE_MAX, "the thumbnail fetch carries THUMB_SOURCE_MAX as its cap");
    // Preview: the bound is FILE_PREVIEW_MAX bytes of the file's start whatever `max` the caller asks; past it, stopped.
    const p = await preview(w, w.hash, token, "big.txt", 1024 * 1024 * 1024);
    assert.equal(p.ok, true, `preview of a large file reads its start: ${JSON.stringify(p)}`);
    assert.ok(w.host.bytesReturned("big.txt") <= FILE_PREVIEW_MAX, `a preview read ${w.host.bytesReturned("big.txt")} bytes from the host; the bound is ${FILE_PREVIEW_MAX}`);
    assert.ok(p.data.read <= FILE_PREVIEW_MAX, `a caller max past the bound read ${p.data.read} bytes`);
    assert.equal(p.data.size, THUMB_SOURCE_MAX + 1024 * 1024, `the size is the file's: ${JSON.stringify(p.data)}`);
    assert.equal(p.data.stopped, true, `a file past the bound is stopped: ${JSON.stringify(p.data)}`);
    for (const c of w.host.calls.filter((c) => c.call === "fetch" && c.args.path === "big.txt")) {
        assert.ok((c.args.offset ?? 0) + (c.args.length ?? Infinity) <= FILE_PREVIEW_MAX, `a preview fetched past the bound: ${JSON.stringify(c.args)}`);
    }
    await thumb(w, w.hash, token, "ok.png");
    assert.ok(w.host.bytesReturned("ok.png") > 0, "control: a small file is read");
});

// --- R9 extension: a file over the host's fetch cap previews no byte and answers invalid with PREVIEW_SENTENCE.tooLarge ---

test("RED TEAM (mount preview): a file over the host's fetch cap previews no byte and answers invalid with PREVIEW_SENTENCE.tooLarge", T, async () => {
    // The host's own fetch cap (window-ml-host PROTOCOL.md, `fetch`; the host refuses any cap above it): no constant in
    // this repo mirrors it.
    const HOST_FETCH_CAP = 64 * 1024 * 1024;
    const size = HOST_FETCH_CAP + 1;
    const w = await world({
        entries: [
            { path: "huge.txt", kind: "file", size },
            { path: "ok.txt", kind: "file", data: Buffer.from("fine") },
        ],
    });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    const r = await preview(w, w.hash, token, "huge.txt", FILE_PREVIEW_MAX);
    assert.equal(r.ok, false, `preview over the host's fetch cap: ${JSON.stringify(r)}`);
    assert.equal(r.error?.code, "invalid", JSON.stringify(r));
    assert.equal(r.error?.message, PREVIEW_SENTENCE.tooLarge, JSON.stringify(r));
    assert.ok(w.host.calls.some((c) => c.call === "stat" && c.args.path === "huge.txt"), "control: the host was asked stat");
    assert.equal(w.host.calls.filter((c) => c.call === "fetch" && c.args.path === "huge.txt").length, 0, `the host was asked fetch for a file over its cap: ${JSON.stringify(w.host.calls.filter((c) => c.call === "fetch"))}`);
    assert.equal(w.host.bytesReturned("huge.txt"), 0, "bytes came back for a file over the host's fetch cap");
    const text = JSON.stringify(r);
    for (const [what, bad] of [["the path", "huge.txt"], ["the root", "/w/"], ["the size", String(size)]]) assert.equal(text.includes(bad), false, `the answer carries ${what}: ${text}`);
    assert.equal(/\d/.test(text), false, `the answer carries a figure: ${text}`);
    const ok = await preview(w, w.hash, token, "ok.txt", FILE_PREVIEW_MAX);
    assert.equal(ok.ok, true, `control: a small file previews: ${JSON.stringify(ok)}`);
});

// --- R10: a hub client asking a mount's thumbnail or preview gets `unsupported`, and its listing carries no `detail` ---

test("RED TEAM (panel mounts): a hub client asking a mount's thumbnail or preview gets `unsupported`, and its listing carries no `detail`", T, async () => {
    const asked = [];
    const TOKEN = "T0K-panel-9a2c";
    const server = (k) => {
        if (k === "thumbnailFile") return { ok: DEFAULT_THUMB };
        if (k === "listFiles") return { ok: { entries: [] } };
        return { ok: { text: "hello", truncated: false } };
    };
    const { run } = bareWorld(server, { asked, panelMounts: fakeMounts(asked, { token: TOKEN }) });
    const hub = { via: "hub", scopes: ["view"] };
    for (const [type, command, dep] of [
        ["files.thumbnail", { type: "files.thumbnail", session: SESSION, path: "a.png", mount: TOKEN }, "thumbnail"],
        ["files.preview", { type: "files.preview", session: SESSION, path: "a.png", mount: TOKEN, max: FILE_PREVIEW_MAX }, "preview"],
    ]) {
        const before = asked.length;
        const r = await run(command, hub);
        assert.equal(r.ok, false, `hub ${type}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.code, "unsupported", `hub ${type}: ${JSON.stringify(r)}`);
        assert.equal(asked.slice(before).some((a) => a[0] === `panelMounts.${dep}`), false, `hub ${type}: the handler asked the mounts layer: ${JSON.stringify(asked.slice(before))}`);
        // Positive control: this browser's own page reaches the mounts layer for the same command.
        const mine = await run(command, { via: "this browser" });
        assert.equal(mine.ok, true, `this browser ${type}: ${JSON.stringify(mine)}`);
        assert.ok(asked.some((a) => a[0] === `panelMounts.${dep}` && a.includes(TOKEN)), `control: this browser ${type} reached the mounts layer: ${JSON.stringify(asked)}`);
    }
    // Listing: a hub client's request asks the mounts layer with no detail; this browser's asks for it.
    asked.length = 0;
    const hubList = await run({ type: "files.list", session: SESSION, path: "", mount: TOKEN }, hub);
    assert.equal(hubList.ok, true, JSON.stringify(hubList));
    const mineList = await run({ type: "files.list", session: SESSION, path: "", mount: TOKEN }, { via: "this browser" });
    assert.equal(mineList.ok, true, JSON.stringify(mineList));
    const lists = asked.filter((a) => a[0] === "panelMounts.list");
    assert.equal(lists.length, 2, `control: both listings reached the mounts layer: ${JSON.stringify(asked)}`);
    assert.equal("detail" in (lists[0][4] ?? {}), false, `the hub listing asked for detail: ${JSON.stringify(lists[0])}`);
    assert.equal(lists[1][4]?.detail, true, `this browser's listing did not ask for detail: ${JSON.stringify(lists[1])}`);
    assert.equal("detail" in hubList.data, false, `the hub listing carries detail: ${JSON.stringify(hubList.data)}`);
});

// --- R11: only a person's command gets the mounts field; a run, ml.fs, a tool or a page message reaching the three commands with a mount token is refused ---

test("RED TEAM (panel mounts): only a person's command gets the mounts field, and a run, ml.fs, a tool or a page message reaching any of the three commands with a mount token is refused", T, async () => {
    const asked = [];
    const TOKEN = "T0K-mounts-7d1e";
    const server = (k) => {
        if (k === "thumbnailFile") return { ok: DEFAULT_THUMB };
        if (k === "listFiles") return { ok: { entries: [], count: { attached: 0, agent: 0 } } };
        return { ok: { text: "hello", truncated: false } };
    };
    const { run } = bareWorld(server, { asked, panelMounts: fakeMounts(asked, { token: TOKEN, name: "workproj" }) });
    // The person's own clients get the mounts field at the root of `files`: this browser, and a hub device (the spec's
    // roots listing names a hub client too; ruling B excludes runs, ml.fs, tools and pages).
    const mine = await run({ type: "files.list", session: SESSION, path: "" }, { via: "this browser" });
    assert.equal(mine.ok, true, JSON.stringify(mine));
    assert.deepEqual(mine.data?.mounts, [{ token: TOKEN, name: "workproj" }], "control: this browser's root listing carries the mounts field");
    const hub = await run({ type: "files.list", session: SESSION, path: "" }, { via: "hub", scopes: ["view"] });
    assert.equal(hub.ok, true, JSON.stringify(hub));
    assert.deepEqual(hub.data?.mounts, [{ token: TOKEN, name: "workproj" }], "control: a hub client's root listing carries the mounts field");
    // Any other origin reaching files.list at the root gets the shelf answer: no mounts field, no token, no root name, and
    // the mounts layer is not even asked.
    for (const from of [{ via: "run" }, { via: "ml.fs" }, { via: "tool" }, { via: "page" }, {}]) {
        asked.length = 0;
        const r = await run({ type: "files.list", session: SESSION, path: "" }, from);
        const text = JSON.stringify(r);
        assert.equal("mounts" in (r.data ?? {}), false, `from ${JSON.stringify(from)}: mounts field in ${text}`);
        assert.equal(text.includes(TOKEN), false, `from ${JSON.stringify(from)}: the token is in ${text}`);
        assert.equal(text.includes("workproj"), false, `from ${JSON.stringify(from)}: a root name is in ${text}`);
        assert.equal(asked.some((a) => a[0] === "panelMounts.roots"), false, `from ${JSON.stringify(from)}: the mounts layer was asked for roots: ${JSON.stringify(asked)}`);
    }
    // With a mount token, those origins are refused by all three commands, and the mounts layer never sees the token.
    asked.length = 0;
    for (const from of [{ via: "run" }, { via: "ml.fs" }, { via: "tool" }, { via: "page" }, {}]) {
        for (const command of [
            { type: "files.list", session: SESSION, path: "", mount: TOKEN },
            { type: "files.thumbnail", session: SESSION, path: "a.png", mount: TOKEN },
            { type: "files.preview", session: SESSION, path: "a.png", mount: TOKEN, max: FILE_PREVIEW_MAX },
        ]) {
            const r = await run(command, from);
            assert.equal(r.ok, false, `from ${JSON.stringify(from)}, ${command.type}: ${JSON.stringify(r)}`);
        }
    }
    assert.equal(asked.some((a) => a[0].startsWith("panelMounts.") && a.includes(TOKEN)), false, `a refused origin's token reached the mounts layer: ${JSON.stringify(asked)}`);
    // Positive controls: a person's command with the token reaches the mounts layer for all three.
    asked.length = 0;
    for (const [command, dep] of [
        [{ type: "files.list", session: SESSION, path: "", mount: TOKEN }, "list"],
        [{ type: "files.thumbnail", session: SESSION, path: "a.png", mount: TOKEN }, "thumbnail"],
        [{ type: "files.preview", session: SESSION, path: "a.png", mount: TOKEN, max: FILE_PREVIEW_MAX }, "preview"],
    ]) {
        const r = await run(command, { via: "this browser" });
        assert.equal(r.ok, true, `control: this browser's ${command.type}: ${JSON.stringify(r)}`);
        assert.ok(asked.some((a) => a[0] === `panelMounts.${dep}` && a.includes(TOKEN)), `control: this browser's ${command.type} reached the mounts layer: ${JSON.stringify(asked)}`);
    }
    // No route from a page reaches them: not the relay's table, not a page-started type, not a builtin tool.
    const mapped = JSON.stringify(HANDLE_MAP);
    assert.doesNotMatch(mapped, /FILES_LIST|FILES_THUMB|FILES_PREVIEW|files\.(list|thumbnail|preview)/);
    for (const t of PAGE_STARTED_TYPES) assert.doesNotMatch(t, /FILES_(LIST|THUMB|PREVIEW)/, t);
    for (const tool of builtinTools()) assert.doesNotMatch(tool.name, /files?_(list|thumbnail|preview)|mount/i, `builtin tool ${tool.name} names the files commands`);
    // A page's own connection to the index port is refused and hears nothing.
    const w = await world({ entries: [] });
    const page = w.bg.connect("ml-sessions", { url: "https://evil.example/", tab: { id: 7 } });
    page.send({ type: "cmd", id: 1, command: { type: "files.list", session: sess(w.hash), path: "", mount: TOKEN } });
    for (let i = 0; i < 10; i++) await tick();
    assert.equal(page.wasDisconnected(), true, "a page is not given the index port");
    assert.deepEqual(page.messages, [], "a page hears nothing from the index port");
});

// --- R12: more than 64 thumbnail requests for one page, or more than four in flight, never makes more host reads than the bound ---

test("RED TEAM (panel mounts): more than 64 thumbnail requests for one page, or more than four in flight, never makes more host reads than the bound", T, async (t) => {
    await t.test("more than 64 for one page", async () => {
        const names = Array.from({ length: 70 }, (_, i) => `f${String(i).padStart(2, "0")}.png`);
        const w = await world({ entries: names.map((n) => ({ path: n, kind: "file", data: Buffer.from("PNGDATA") })) });
        const token = await tokenOf(w, w.hash, 1);
        const page = await list(w, w.hash, token, "");
        assert.equal(page.ok, true, JSON.stringify(page));
        assert.equal(page.data.entries.length, 70, "control: the listing page holds 70 entries");
        const readPaths = new Set();
        let past = 0;
        for (const n of names) {
            const r = await thumb(w, w.hash, token, n);
            const read = w.host.calls.some((c) => c.call === "stat" && c.args.path === n);
            if (read) {
                // The fixture bytes are not a raster, so a request inside the cap that reaches the host answers unsupported.
                readPaths.add(n);
                assert.ok(r.ok === true || r.error?.code === "unsupported", `${n}: a host-read request inside the cap answered ${JSON.stringify(r)}`);
            } else {
                assert.equal(r.ok, false, `${n}: ${JSON.stringify(r)}`);
                assert.equal(r.error?.code, "unavailable", `${n}: ${JSON.stringify(r)}`);
                past++;
            }
        }
        assert.ok(readPaths.size <= 64, `the host was read for ${readPaths.size} paths of one page`);
        assert.ok(readPaths.size > 0, "control: the first request was read");
        assert.ok(past >= 70 - 64, `requests past 64 did not answer unavailable: ${past}`);
    });
    await t.test("more than four in flight", async () => {
        const names = Array.from({ length: 10 }, (_, i) => `g${i}.png`);
        const w = await world({ entries: names.map((n) => ({ path: n, kind: "file", data: Buffer.from("PNGDATA") })), hostOpts: { slowFetchMs: 25 } });
        const token = await tokenOf(w, w.hash, 1);
        assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the listing page");
        const answers = await Promise.all(names.map((n) => thumb(w, w.hash, token, n)));
        assert.equal(answers.length, 10, "all ten requests answer");
        assert.ok(w.host.maxInFlightFetch > 0, "control: the host was fetched");
        assert.ok(w.host.maxInFlightFetch <= 4, `${w.host.maxInFlightFetch} fetches were in flight at once`);
    });
});

// --- R13: listing and thumbnailing a root leaves the folder's entries and bytes unchanged ---

test("RED TEAM (panel mounts): listing, thumbnailing and previewing a root leaves the folder's entries and bytes unchanged: no marker, no exclude line and no temp file appear", T, async () => {
    const entries = [{ path: "a.png", kind: "file", data: Buffer.from("PNGDATA-A") }, { path: "sub/b.txt", kind: "file", data: Buffer.from("hello b") }];
    const before = new Map(entries.map((e) => [e.path, Buffer.from(e.data ?? [])]));
    const w = await world({ entries, sessions: 1 });
    const token = await tokenOf(w, w.hash, 1);
    assert.equal((await list(w, w.hash, token, "")).ok, true, "control: the root lists");
    assert.equal((await list(w, w.hash, token, "sub")).ok, true, "control: the subfolder lists");
    await thumb(w, w.hash, token, "a.png");
    await preview(w, w.hash, token, "sub/b.txt");
    const allowed = new Set(["hello", "configure", "mount", "unmount", "list", "stat", "fetch"]);
    for (const c of w.host.calls) assert.ok(allowed.has(c.call), `the host was asked ${c.call}: ${JSON.stringify(c)}`);
    for (const c of w.host.calls.filter((c) => c.call === "mount")) {
        assert.equal(c.args.mode, "ro", `a panel mount must be read-only: ${JSON.stringify(c.args)}`);
        assert.equal("uploads" in c.args, false, `a panel mount asks for uploads: ${JSON.stringify(c.args)}`);
        assert.equal("create" in c.args, false, `a panel mount asks for create: ${JSON.stringify(c.args)}`);
    }
    assert.deepEqual([...w.host.byPath.keys()].sort(), [...before.keys()].sort(), `the folder's entries changed: ${JSON.stringify([...w.host.byPath.keys()])}`);
    for (const [p, data] of before) assert.deepEqual(w.host.byPath.get(p).data, data, `${p}'s bytes changed`);
    assert.ok(w.host.calls.some((c) => c.call === "list") && w.host.calls.some((c) => c.call === "fetch"), "control: the host was listed and fetched");
});

// --- R14: past PANEL_MOUNTS_MAX, the least recently listed panel mount is released first; the host connection never reaches Busy ---

test("RED TEAM (panel mounts): past PANEL_MOUNTS_MAX, the least recently listed panel mount is released first, and the host connection never reaches Busy", T, async (t) => {
    await t.test("LRU release at the cap", async () => {
        const roots = Array.from({ length: 17 }, (_, i) => `/w/root${String(i + 1).padStart(2, "0")}`);
        const w = await world({ roots, entries: roots.flatMap((r, i) => [{ path: `f${i}.txt`, kind: "file", data: Buffer.from(`r${i}`) }]) });
        const rl = await rootsOf(w, w.hash);
        assert.equal(rl.ok, true, JSON.stringify(rl));
        assert.equal(rl.data.mounts.length, 17, "control: the roots listing carries all 17 roots");
        const tokens = rl.data.mounts.map((m) => m.token);
        for (let i = 0; i < 16; i++) {
            const r = await list(w, w.hash, tokens[i], "");
            assert.equal(r.ok, true, `root ${i + 1}: ${JSON.stringify(r)}`);
        }
        // List root 1 again, so root 2 is now the least recently listed.
        assert.equal((await list(w, w.hash, tokens[0], "")).ok, true, "control: root 1 lists again");
        const mountsBefore = w.host.calls.filter((c) => c.call === "mount").length;
        const r17 = await list(w, w.hash, tokens[16], "");
        assert.equal(r17.ok, true, `root 17 lists: ${JSON.stringify(r17)}`);
        assert.ok(w.host.maxActiveMounts <= 16, `the host held ${w.host.maxActiveMounts} panel mounts at once`);
        assert.equal(w.host.busy, 0, "the host answered Busy");
        assert.ok(w.host.calls.filter((c) => c.call === "mount").length >= 17 || mountsBefore >= 16, "control: each root was mounted");
        // The least recently listed (root 2) is the one released: its token is unknown, root 1's still lists.
        const before = w.host.calls.length;
        const gone = await list(w, w.hash, tokens[1], "");
        assert.equal(gone.ok, false, `the released root's token still lists: ${JSON.stringify(gone)}`);
        assert.equal(gone.error?.code, "invalid", JSON.stringify(gone));
        assert.equal(w.host.calls.length, before, `the released token reached the host: ${JSON.stringify(w.host.calls.slice(before))}`);
        assert.equal((await list(w, w.hash, tokens[0], "")).ok, true, "control: the most recently listed root still lists");
        assert.ok(w.host.calls.some((c) => c.call === "unmount"), "the runtime unmounted the released panel mount");
    });
    await t.test("a host Busy on a panel mount answers unavailable", async () => {
        const w = await world({
            entries: [{ path: "a.txt", kind: "file", data: Buffer.from("hello") }],
            hostOpts: { hooks: { mount: () => { throw hostErr("Busy", "the host is busy"); } } },
        });
        const token = await tokenOf(w, w.hash, 1);
        const r = await list(w, w.hash, token, "");
        assert.equal(r.ok, false, `a busy mount is not a listing: ${JSON.stringify(r)}`);
        assert.equal(r.error?.code, "unavailable", JSON.stringify(r));
    });
});

// --- R15: a roots listing carries each root's `name` and `token` only; no parent segment ever appears; a host without mounts is never asked ---

test("RED TEAM (panel mounts): a roots listing carries each root's `name` and `token` only, a hub client never gets a root's full path, a host reached over the hub (mounts: false) is never asked, and no parent segment of any root appears in the answer", T, async () => {
    const roots = ["/Users/me/a/work", "/Users/me/b/work", "/opt/other"];
    const w = await world({ roots, entries: [] });
    const r = await rootsOf(w, w.hash);
    assert.equal(r.ok, true, JSON.stringify(r));
    const mounts = r.data?.mounts;
    assert.ok(Array.isArray(mounts) && mounts.length === 3, `control: a roots listing carries three mounts: ${JSON.stringify(r.data)}`);
    assert.deepEqual(mounts.map((m) => m.name), ["work", "work (2)", "other"], `names are last segments, shared last segments numbered in settings order: ${JSON.stringify(mounts)}`);
    for (const m of mounts) {
        assert.deepEqual(Object.keys(m).sort(), ["name", "token"], `a mount carries name and token only: ${JSON.stringify(m)}`);
        assert.equal(typeof m.token, "string"); assert.ok(m.token.length > 0);
        assert.equal(/[/\\]/.test(m.name), false, `a name holds a path separator: ${JSON.stringify(m.name)}`);
    }
    assert.equal(new Set(mounts.map((m) => m.token)).size, 3, "each root has its own token");
    const text = JSON.stringify(r);
    for (const bad of ["Users", "/opt", "me/a", "a/work", "b/work", "/Users"]) assert.equal(text.includes(bad), false, `a parent segment of a root is in the answer (${bad}): ${text}`);
    // A host that does not offer mounts (one reached over the hub answers `mounts: false`) is never asked, and no mounts are listed.
    const noMounts = await world({ roots, entries: [], hostOpts: { mounts: false } });
    const nm = await rootsOf(noMounts, noMounts.hash);
    assert.equal(nm.ok, true, `the shelf answer still comes: ${JSON.stringify(nm)}`);
    assert.equal("mounts" in (nm.data ?? {}), false, `a host without mounts listed some: ${JSON.stringify(nm.data)}`);
    assert.equal(noMounts.host.calls.some((c) => !["hello", "configure"].includes(c.call)), false, `a host without mounts was asked: ${JSON.stringify(noMounts.host.calls)}`);
});

// --- R16: privacy mode on for every tab still shows each session's own panel the runtime's roots (spec Q1: every session shows the same roots; the roots listing is the person's view, not a run's read) ---

test("RED TEAM (panel mounts): with privacy mode on for every tab, every session's roots listing shows the same roots in the same order under its own tokens, a mounted listing still answers, and the switch is live in the same worker", T, async () => {
    const roots = ["/w/notes", "/w/work"];
    const entries = [{ path: "a.txt", kind: "file", data: Buffer.from("hello") }];
    const SHEET = "https://docs.google.com/spreadsheets/d/abc/export?format=csv";
    const EXT = { url: "chrome-extension://test/sidebar.html" };
    const w = await world({ roots, entries, sessions: 2, local: { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } }, session: { privacyModeSession: true } });
    const [A, B] = w.hashes;
    // The switch is live in this worker: a sheet read answers the fixed sentence and makes no request.
    const sheet = await w.bg.send({ type: "FETCH_SHEET", payload: { url: SHEET } }, EXT);
    assert.equal(sheet?.error, PRIVACY_REFUSAL, `the seeded switch is not honoured in this worker: ${JSON.stringify(sheet)?.slice(0, 160)}`);
    assert.deepEqual(w.bg.calls.filter((c) => String(c.url).includes("docs.google.com")), [], "a request went out with privacy on for every tab");
    // Control: with the switch off the same read asks Google.
    const off = await world({ roots, entries });
    await off.bg.send({ type: "FETCH_SHEET", payload: { url: SHEET } }, EXT);
    assert.ok(off.bg.calls.some((c) => String(c.url).includes("docs.google.com")), "control: with privacy off the sheet read asks Google");
    // Every session's panel still gets the same roots, in settings order, one token each, and no parent segment.
    const ra = await rootsOf(w, A), rb = await rootsOf(w, B);
    for (const [who, r] of [["A", ra], ["B", rb]]) {
        assert.equal(r.ok, true, `${who}: roots listing under privacy: ${JSON.stringify(r)}`);
        assert.deepEqual(r.data?.mounts?.map((m) => m.name), ["notes", "work"], `${who}: the same roots in the same order`);
        for (const m of r.data.mounts) assert.deepEqual(Object.keys(m).sort(), ["name", "token"], `${who}: a mount carries name and token only: ${JSON.stringify(m)}`);
    }
    const ta = ra.data.mounts.map((m) => m.token), tb = rb.data.mounts.map((m) => m.token);
    assert.equal(new Set([...ta, ...tb]).size, 4, `each session's root has its own token: ${JSON.stringify([ta, tb])}`);
    const text = JSON.stringify([ra, rb]);
    for (const bad of ["/w/", "notes/", "Users"]) assert.equal(text.includes(bad), false, `a parent segment reached a client (${bad}): ${text}`);
    // A person's mounted listing, thumbnail and preview still answer while the switch is on, and only for the session's own token.
    const la = await list(w, A, ta[1], "");
    assert.equal(la.ok, true, `A's work root listing under privacy: ${JSON.stringify(la)}`);
    assert.deepEqual(la.data.entries.map((e) => e.name), ["a.txt"]);
    // A thumbnail of a file that is not an image is answered (its refusal is not the unknown-token one): the host is asked for it.
    const th = await thumb(w, A, ta[1], "a.txt");
    assert.notEqual(th.error?.message, "no such folder: list the roots again", `A's thumbnail under privacy is not an unknown token: ${JSON.stringify(th)}`);
    assert.ok(w.host.calls.some((c) => c.call === "stat" && c.args.path === "a.txt"), "the host was asked for the thumbnail's file under privacy");
    assert.equal((await preview(w, A, ta[1], "a.txt")).ok, true, "A's preview under privacy");
    const other = await list(w, B, ta[1], "");
    assert.equal(other.ok, false, `control: A's token is not B's: ${JSON.stringify(other)}`);
    assert.equal(other.error?.code, "invalid");
});
