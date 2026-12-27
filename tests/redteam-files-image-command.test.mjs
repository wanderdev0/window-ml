// redteam-files-image-command.test.mjs — RED TEAM for `files.image`'s command (docs/spec/REPLY_IMAGES.md, slice 1):
// who may ask it, what a hub sender, a run, a page or a mount token gets, whether a request can change the answer by
// asking for a size, and that a privacy-covered session's file draws as usual.
//
// Rows are driven either through `createCommandHandler` with a recording deps proxy or through the BUILT worker
// (`tests/helpers.js` `loadBackground`, the `ml-sessions` port as the chat page uses it, a fake host on the native
// port). Sibling redteam-files-image-*.test.mjs files hold the server, hub, worker-queue, offscreen and page rows.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { SessionIndex } = await import("../src/session/session-index.ts");
const { createCommandHandler } = await import("../src/session/session-commands.ts");
const { HANDLE_MAP, PAGE_STARTED_TYPES } = await import("../src/page-relay.ts");
const { builtinTools } = await import("../src/tools/tool-registry.ts");
const { MOUNT_SENTENCE } = await import("../src/session/files-mount-say.ts");
const { COMMAND_SCOPE } = await import("../src/session/session-host.ts");
const { PRIVACY_REFUSAL } = await import("../src/sw/sw-privacy.ts");

const T = { timeout: 30000 };
const PAGE = { url: "chrome-extension://test/chat.html" };
const HASH = "c0de0001";
const SESSION = { runtime: "local", hash: HASH };
const sess = (hash) => ({ runtime: "local", hash });
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 20000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const b64 = (buf) => Buffer.from(buf).toString("base64");

// --- a fake mount host, a worker world, and the bare handler with a recording deps proxy ---

function panelHost({ roots = ["/w/work"], entries = [], mounts: offers = true, perConnection = 64, listPageSize = 500, hooks = {} } = {}) {
    const calls = [];
    const connections = [];
    const byPath = new Map(entries.map((e) => [e.path, e]));
    let end = null;
    let state = null;
    const bytes = new Map();
    const hostErr = (code, message, detail) => Object.assign(new Error(message), { code, detail });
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
                const fail = (err) => { c.rejects.push(err.code); return e.send({ seq, error: { code: err.code ?? "Failed", message: err.message, ...(err.detail ? { detail: err.detail } : {}) } }); };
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
                        bytes.set(args.path, (bytes.get(args.path) ?? 0) + chunk.length);
                        return reply(answer);
                    }
                    return fail(hostErr("BadRequest", `unknown call ${call}`));
                } catch (err) { return fail(err); }
            };
        },
    };
    return host;
}

/** A 4x4 PNG header, enough for the mount's image server to read its size. */
const PNG4 = Uint8Array.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52, 0, 0, 0, 4, 0, 0, 0, 4, 8, 6, 0, 0, 0]);
/** A clean WebP data URL whose VP8 header claims `w x h`. */
const webpHeader = (w, h) => {
    const a = new Uint8Array(30);
    a.set(Buffer.from("RIFF"), 0); a.set(Buffer.from("WEBP"), 8); a.set(Buffer.from("VP8 "), 12);
    a[23] = 0x9d; a[24] = 0x01; a[25] = 0x2a;
    a[26] = w & 255; a[27] = (w >> 8) & 255; a[28] = h & 255; a[29] = (h >> 8) & 255;
    return a;
};
const webpUrl = (w, h) => `data:image/webp;base64,${b64(webpHeader(w, h))}`;
const ANSWER_IMAGE = webpUrl(2, 2);
const ANSWER = { image: ANSWER_IMAGE, width: 2, height: 2, source: { width: 2, height: 2, format: "png" }, size: 29, mtimeMs: 1 };
const DRAWN4 = { image: webpUrl(4, 4), width: 4, height: 4 };

/**
 * A worker world: a fake mount host on the native port, shell on with `roots`, a detached run as the session, the
 * extension page's `ml-sessions` port, and the offscreen document's image answers stubbed on `chrome.runtime.sendMessage`.
 */
async function world({ roots = ["/w/work"], entries = [], hostOpts = {}, config = {}, sessions = 1, local = {}, session, imageReply = { ok: ANSWER } } = {}) {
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
    const sentMessages = [];
    const origSend = bg.context.chrome.runtime.sendMessage;
    bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => {
        sentMessages.push(msg);
        if (msg?.type === "FILES_LIST") return { ok: { entries: [], ...(msg.detail ? { detail: true } : {}), ...(msg.path === "" ? { count: { attached: 0, agent: 0 } } : {}) } };
        if (msg?.type === "FILES_IMAGE") return imageReply;
        if (msg?.type === "FILES_IMAGE_DRAW") return DRAWN4;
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
    return { bg, host, port, cmd, start, hash: hashes[0], hashes, sentMessages };
}
const rootsOf = (w, hash) => w.cmd({ type: "files.list", session: sess(hash), path: "" });
const imageCmd = (w, hash, command) => w.cmd({ type: "files.image", session: sess(hash), ...command });
async function tokenOf(w, hash, roots) {
    const r = await rootsOf(w, hash);
    assert.equal(r.ok, true, `control: the roots listing answers: ${JSON.stringify(r)}`);
    assert.ok(Array.isArray(r.data?.mounts) && r.data.mounts.length === roots, `control: the roots listing carries ${roots} mount(s): ${JSON.stringify(r.data)}`);
    return r.data.mounts[0].token;
}

const startEvent = (hash) => ({ kind: "agent", id: hash, ts: 1, save: false, session: { hash, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null });

/** A bare command handler over an index holding one session, with every unknown dep a recording stub. */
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

/** A PanelMounts-shaped recorder: `roots`, `list`, `thumbnail`, `preview` and `image`. */
function fakeMounts(asked, { token = "T0K-panel-9a2c", name = "workproj" } = {}) {
    const rec = (k, ...a) => { asked.push([`panelMounts.${k}`, ...a]); };
    return {
        roots(hash) { rec("roots", hash); return [{ token, name }]; },
        async list(hash, t, path, opts) { rec("list", hash, t, path, opts); return { ok: { entries: [], readonly: true } }; },
        async thumbnail(hash, t, path) { rec("thumbnail", hash, t, path); return { ok: ANSWER }; },
        async image(hash, t, path) { rec("image", hash, t, path); return { ok: ANSWER }; },
        async preview(hash, t, path, max) { rec("preview", hash, t, path, max); return { ok: { size: 1, text: "h", read: 1, stopped: false } }; },
        async release() {},
        touches() { return false; },
    };
}

// --- row 1: no page, content script or hub client gets an answer; the extension page does ---

test("RED TEAM (image command): files.image is on no page relay, no page-started type and no builtin tool, a page's port to the index is refused, and an extension page reaches the handler", { ...T }, async () => {
    assert.equal(COMMAND_SCOPE["files.image"], "view", "the command's declared scope");
    const mapped = JSON.stringify(HANDLE_MAP);
    assert.doesNotMatch(mapped, /FILES_IMAGE|files\.image/, "files.image is named by the page relay");
    for (const t of PAGE_STARTED_TYPES) assert.doesNotMatch(t, /FILES_IMAGE|files\.image/, t);
    for (const tool of builtinTools()) {
        assert.doesNotMatch(tool.name, /files?_image|files\.image/i, `builtin tool ${tool.name} names the image command`);
        for (const factory of tool.factories) assert.doesNotMatch(factory, /files?_image/i, `builtin tool ${tool.name} factory ${factory}`);
    }
    // A page's own connection to the index port is refused and hears nothing.
    const w = await world({ entries: [] });
    const page = w.bg.connect("ml-sessions", { url: "https://evil.example/", tab: { id: 7 } });
    page.send({ type: "cmd", id: 1, command: { type: "files.image", session: sess(w.hash), path: "agent/plot.png" } });
    for (let i = 0; i < 10; i++) await tick();
    assert.equal(page.wasDisconnected(), true, "a page is not given the index port");
    assert.deepEqual(page.messages, [], "a page hears nothing from the index port");
    // Positive control: the extension page's own command reaches the handler: an unknown session is the handler's
    // sentence, not the dispatcher's "not available" refusal.
    const missing = await w.cmd({ type: "files.image", session: sess("deadbeef"), path: "agent/plot.png" });
    assert.equal(missing.ok, false, JSON.stringify(missing));
    assert.equal(missing.error?.code, "not-found", JSON.stringify(missing));
    assert.equal(missing.error?.message, "no such session on this browser", "the extension page reached the handler");
    assert.equal(w.sentMessages.some((m) => m?.type === "FILES_IMAGE"), false, "an unknown session asked the offscreen document nothing");
});

test("RED TEAM (image command): a hub sender, a run, ml.fs, a tool and a page are refused unsupported before any lookup, and the mounts layer never sees their token", { ...T }, async () => {
    const asked = [];
    const TOKEN = "T0K-image-7d1e";
    const server = (k) => {
        if (k === "imageFile") return { ok: ANSWER };
        if (k === "listFiles") return { ok: { entries: [] } };
        return { ok: ANSWER };
    };
    const { run } = bareWorld(server, { asked, panelMounts: fakeMounts(asked, { token: TOKEN, name: "workproj" }) });
    const hub = { via: "hub", scopes: ["view"] };
    const commands = [
        { type: "files.image", session: SESSION, path: "agent/plot.png" },
        { type: "files.image", session: SESSION, path: "agent/plot.png", mount: TOKEN },
        { type: "files.image", session: { runtime: "local", hash: "deadbeef" }, path: "agent/plot.png" },
    ];
    for (const from of [hub, { via: "run" }, { via: "ml.fs" }, { via: "tool" }, { via: "page" }, {}]) {
        for (const command of commands) {
            const before = asked.length;
            const r = await run(command, from);
            const label = `${JSON.stringify(from)} ${JSON.stringify(command)}`;
            assert.equal(r.ok, false, `${label}: ${JSON.stringify(r)}`);
            assert.equal(r.error?.code, "unsupported", `${label}: ${JSON.stringify(r)}`);
            assert.deepEqual(asked.slice(before), [], `${label}: a dependency or the mounts layer was asked: ${JSON.stringify(asked.slice(before))}`);
        }
    }
    assert.equal(asked.some((a) => a[0].startsWith("panelMounts.") && a.includes(TOKEN)), false, `a refused origin's token reached the mounts layer: ${JSON.stringify(asked)}`);
    assert.equal(asked.some((a) => a[0] === "sessionCovered"), false, "a refused origin reached the privacy check");
    // Positive controls: this browser's own command reaches the shelf server, and the mounts layer for a token.
    asked.length = 0;
    const mine = await run(commands[0], { via: "this browser" });
    assert.equal(mine.ok, true, JSON.stringify(mine));
    assert.deepEqual(mine.data, ANSWER);
    const mounted = await run(commands[1], { via: "this browser" });
    assert.equal(mounted.ok, true, JSON.stringify(mounted));
    assert.deepEqual(mounted.data, ANSWER);
    const calls = asked.filter((a) => a[0] !== "panelMounts.roots");
    assert.deepEqual(calls[0], ["imageFile", HASH, "agent/plot.png"], "the shelf server gets the session hash and the path only");
    assert.deepEqual(calls[1], ["panelMounts.image", HASH, TOKEN, "agent/plot.png"], "the mounts layer gets the hash, the token and the path only");
    assert.equal(asked.some((a) => a[0] === "panelMounts.roots"), false, "the roots listing was not asked for a command with the token already given");
});

// --- row 3: a forged token and another session's token answer the same invalid refusal, and the host is not called ---

test("RED TEAM (image command): a forged mount token and another session's token answer the same invalid refusal, and the host is not called", { ...T }, async () => {
    const w = await world({ roots: ["/w/work"], entries: [{ path: "plot.png", kind: "file", data: Buffer.from(PNG4) }], sessions: 2 });
    const [A, B] = w.hashes;
    const tokenA = await tokenOf(w, A, 1);
    await tokenOf(w, B, 1);
    // Positive control: A's own token draws the mounted image.
    const ok = await imageCmd(w, A, { path: "plot.png", mount: tokenA });
    assert.equal(ok.ok, true, `control: the session's own token draws: ${JSON.stringify(ok)}`);
    assert.ok(w.host.calls.some((c) => c.call === "stat" && c.args.path === "plot.png"), "control: the host was asked for the file");
    const before = w.host.calls.length;
    const answers = [];
    for (const [label, hash, mount] of [["forged", A, "forged-token-4a7e"], ["another session's", B, tokenA]]) {
        const r = await imageCmd(w, hash, { path: "plot.png", mount });
        assert.equal(r.ok, false, `${label}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.code, "invalid", `${label}: ${JSON.stringify(r)}`);
        assert.equal(r.error?.message, MOUNT_SENTENCE.unknown, `${label}: ${JSON.stringify(r)}`);
        answers.push(r);
    }
    assert.deepEqual(answers[0], answers[1], "a forged token and another session's token are answered alike");
    assert.equal(w.host.calls.length, before, `the host was called for a refused token: ${JSON.stringify(w.host.calls.slice(before))}`);
});

// --- row 9: a request carrying a size or a side changes nothing about the answer ---

test("RED TEAM (image command): size, side and quality fields on a request change nothing about the answer, shelf or mount", { ...T }, async () => {
    const asked = [];
    const TOKEN = "T0K-image-9a2c";
    const { run } = bareWorld((k) => ({ ok: ANSWER }), { asked, panelMounts: fakeMounts(asked, { token: TOKEN }) });
    const over = { side: 8192, size: 10 ** 9, maxBytes: 10 ** 9, max: 10 ** 9, width: 9999, height: 9999, quality: 1, bytes: 10 ** 9 };
    const from = { via: "this browser" };
    asked.length = 0;
    const plain = await run({ type: "files.image", session: SESSION, path: "agent/plot.png" }, from);
    const sized = await run({ type: "files.image", session: SESSION, path: "agent/plot.png", ...over }, from);
    assert.equal(plain.ok, true, JSON.stringify(plain));
    assert.deepEqual(sized, plain, "the answer with size fields differs from the plain one");
    const shelf = asked.filter((a) => a[0] === "imageFile");
    assert.deepEqual(shelf, [["imageFile", HASH, "agent/plot.png"], ["imageFile", HASH, "agent/plot.png"]], "the server was given exactly two arguments, the hash and the path, both times");
    asked.length = 0;
    const plainMount = await run({ type: "files.image", session: SESSION, path: "plot.png", mount: TOKEN }, from);
    const sizedMount = await run({ type: "files.image", session: SESSION, path: "plot.png", mount: TOKEN, ...over }, from);
    assert.equal(plainMount.ok, true, JSON.stringify(plainMount));
    assert.deepEqual(sizedMount, plainMount, "the mounted answer with size fields differs from the plain one");
    assert.deepEqual(asked.filter((a) => a[0] === "panelMounts.image"), [["panelMounts.image", HASH, TOKEN, "plot.png"], ["panelMounts.image", HASH, TOKEN, "plot.png"]], "the mounts layer was given exactly the hash, the token and the path, both times");
});

// --- row 10: a privacy-covered session's file draws as usual, shelf and mount ---

test("RED TEAM (image command): with privacy mode on for every tab and the session covered, a shelf file and a mounted file still draw, and the switch is live in the same worker", { ...T }, async () => {
    const SHEET = "https://docs.google.com/spreadsheets/d/abc/export?format=csv";
    const EXT = { url: "chrome-extension://test/sidebar.html" };
    const w = await world({
        roots: ["/w/work"],
        entries: [{ path: "plot.png", kind: "file", data: Buffer.from(PNG4) }],
        local: { privacyMode: { all: true, tabs: [], urls: {}, pending: [] } },
        session: { privacyModeSession: true },
    });
    // The switch is live in this worker: a sheet read answers the fixed sentence and makes no request.
    const sheet = await w.bg.send({ type: "FETCH_SHEET", payload: { url: SHEET } }, EXT);
    assert.equal(sheet?.error, PRIVACY_REFUSAL, `the seeded switch is not honoured in this worker: ${JSON.stringify(sheet)?.slice(0, 160)}`);
    assert.deepEqual(w.bg.calls.filter((c) => String(c.url).includes("docs.google.com")), [], "a request went out with privacy on for every tab");
    // The session's own shelf file draws as usual: the offscreen document is asked and its answer is returned.
    const shelf = await imageCmd(w, w.hash, { path: "agent/plot.png" });
    assert.equal(shelf.ok, true, `shelf file under privacy: ${JSON.stringify(shelf)}`);
    assert.deepEqual(shelf.data, ANSWER);
    assert.ok(w.sentMessages.some((m) => m?.type === "FILES_IMAGE" && m.session === w.hash && m.path === "agent/plot.png"), "the offscreen document was asked for the shelf image under privacy");
    // A file in a mounted folder draws as usual too, only through the session's own token.
    const token = await tokenOf(w, w.hash, 1);
    const mounted = await imageCmd(w, w.hash, { path: "plot.png", mount: token });
    assert.equal(mounted.ok, true, `mounted file under privacy: ${JSON.stringify(mounted)}`);
    assert.deepEqual(mounted.data, { ...DRAWN4, source: { width: 4, height: 4, format: "png" }, size: PNG4.length, mtimeMs: mounted.data.mtimeMs });
    assert.ok(w.host.calls.some((c) => c.call === "stat" && c.args.path === "plot.png"), "the host was asked for the mounted image under privacy");
});
