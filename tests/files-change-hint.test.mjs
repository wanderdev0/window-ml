// files-change-hint.test.mjs — the files panel's change hint for a folder on disk: the end of a started `ml.sh` call
// (sw-shell-call.ts) reaches the session that listed a root the call could have changed (sw-files-mounts.ts), once per
// window, driven against the fake native host with the worker's modules imported directly.
import { test, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { FileShelf } from "../src/pointers/file-pointer.ts";
import "fake-indexeddb/auto";
import { fakeNativeHost } from "./fake-native-host.mjs";
import { wireCall, wireRun } from "./ml-wire-harness.mjs";
import { SessionIndex } from "../src/session/session-index.ts";
import { SessionServer } from "../src/session/session-server.ts";
import { decodeStreamFrame, encodeStreamFrame } from "../src/hub/runtime/session-relay.ts";

const T = { timeout: 20000 };
const sync = { shellEnabled: true, shellRoots: ["/w/p0"], shellSandbox: true, shellPath: [], chatUrl: "http://host/api/chat/completions", apiKey: "sk-test" };
let native = null;
const sessionStore = {};
globalThis.chrome = {
    runtime: {
        id: "ext-id", lastError: undefined, onMessage: { addListener() {} }, getURL: (p) => p,
        connectNative: (name) => {
            const onMsg = [], onDisc = [];
            let closed = false;
            const close = (why) => { if (closed) return; closed = true; setTimeout(() => { globalThis.chrome.runtime.lastError = { message: why }; for (const f of onDisc) f(); globalThis.chrome.runtime.lastError = undefined; }, 0); };
            const end = { send: (m) => { if (!closed) setTimeout(() => { for (const f of onMsg) f(JSON.parse(JSON.stringify(m))); }, 0); }, close };
            const receive = native ? native(name, end) : null;
            if (!receive) close("Specified native messaging host not found.");
            return { name, postMessage: (m) => { if (closed) throw new Error("disconnected"); receive?.(JSON.parse(JSON.stringify(m))); }, disconnect: () => { closed = true; },
                onMessage: { addListener: (f) => onMsg.push(f) }, onDisconnect: { addListener: (f) => onDisc.push(f) } };
        },
    },
    storage: {
        local: { get: async () => ({}), set: async () => {}, remove: async () => {} },
        sync: { get: async (d) => { return { ...(d ?? {}), ...sync }; }, set: async () => {} },
        // In memory, so the execution log (sw-run-log.ts) can be read back.
        session: {
            get: async (k) => { const keys = typeof k === "string" ? [k] : Array.isArray(k) ? k : Object.keys(k ?? sessionStore); return Object.fromEntries(keys.filter((x) => x in sessionStore).map((x) => [x, sessionStore[x]])); },
            set: async (o) => { Object.assign(sessionStore, JSON.parse(JSON.stringify(o))); }, remove: async (k) => { for (const x of [k].flat()) delete sessionStore[x]; },
        },
        onChanged: { addListener() {} },
    },
};
const { shPut, shRun, setOnCallEnd } = await import("../src/sw/sw-shell-call.ts");
const { panelMounts, hintMountsTouched, MOUNT_HINT_MS } = await import("../src/sw/sw-files-mounts.ts");
const { PANEL_MOUNTS_MAX } = await import("../src/session/files-mounts.ts");
const { storeHeld } = await import("../src/sw/sw-values.ts");
const { addGlobalPolicy, removePolicy } = await import("../src/sw/sw-policies.ts");
const { TokenStore } = await import("../src/pointers/token-pipe.ts");
const { runInboxes } = await import("../src/sw/sw-runs.ts");
const { resolveApproval } = await import("../src/sw/sw-consent.ts");
const { hostAsks, approvalKey } = await import("../src/sw/sw-asks.ts");
const { openTasks, endTasks } = await import("../src/sw/sw-tasks.ts");

let n = 0;
/**
 * A host over two fresh roots that also answers the mount calls. `hold` keeps each `done` until `finish()`.
 * @param opts the fake host's options, `hold`, and `commitError`, the code a put's commit is refused with
 */
function world({ hold = false, commitError, ...opts } = {}) {
    const a = `/w/a${++n}`, b = `/w/b${n}`, held = [];
    const host = fakeNativeHost(opts);
    let end;
    native = (name, e) => {
        end = e;
        const hello = new Set();
        const recv = host.onNative(name, { close: e.close, send: (m) => {
            if (hold && m?.event === "done") { held.push(m); return; }
            e.send(hello.has(m.seq) ? { ...m, value: { ...m.value, mounts: true, put: { max: 1024 } } } : m);
        } });
        return recv && ((m) => {
            if (m.call === "hello") hello.add(m.seq);
            if (m.call === "mount") return e.send({ seq: m.seq, value: { id: `m:${m.args.path}`, path: m.args.path, root: m.args.path, mode: "ro", uploads: null } });
            if (m.call === "unmount") return e.send({ seq: m.seq, value: {} });
            if (m.call === "list") return e.send({ seq: m.seq, value: { entries: [], total: 0, more: false } });
            if (m.call === "put") return e.send({ seq: m.seq, value: { id: "p1", path: `${a}/in/${m.args.path}`, root: a, rel: `in/${m.args.path}`, exists: false, existingSize: null, size: m.args.size, tilde: [], expiresInMs: 60000 } });
            if (m.call === "write") return e.send({ seq: m.seq, value: { id: "p1", received: 3 } });
            if (m.call === "commit") return e.send(commitError ? { seq: m.seq, error: { code: commitError, message: "refused" } } : { seq: m.seq, value: { id: "p1", path: `${a}/in/x.txt`, rel: "in/x.txt", size: 3, sha256: "0" } });
            recv(m);
        });
    };
    sync.shellRoots = [a, b];
    return { host, a, b, finish: () => { for (const m of held.splice(0)) end.send(m); }, held, exit: () => end.close("host exited") };
}
const ctxFor = (runId, extra = {}) => ({ runId, seq: 3, local: { step: 1, seq: 3 }, signal: new AbortController().signal, tokens: new TokenStore(), ...extra });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const until = async (f, ms = 5000) => { const t0 = Date.now(); while (!f()) { if (Date.now() - t0 > ms) throw new Error("timed out waiting"); await sleep(5); } };
/** List the root at `index` as the panel does when a person opens it. */
async function open(hash, index) {
    const roots = await panelMounts.roots(hash);
    const r = await panelMounts.list(hash, roots[index].token, "", {});
    assert.ok("ok" in r, JSON.stringify(r));
}

// The hint's window on a hand-driven clock: a timer of exactly MOUNT_HINT_MS waits in `windows` until `settled()` ends it,
// so no row waits out real time. Every other timer (the fake host's own) runs as usual.
let windows = [];
const realSetTimeout = globalThis.setTimeout;
globalThis.setTimeout = (f, ms, ...rest) => (ms === MOUNT_HINT_MS ? void windows.push(f) : realSetTimeout(f, ms, ...rest));
/** End every window that is open now. A call's end is reported before the call answers, so nothing is still on its way. */
const settled = () => { for (const f of windows.splice(0)) f(); };

let ends = [], hints = [];
beforeEach(() => {
    ends = []; hints = []; windows = [];
    // As sw-sessions.ts binds it, with the session server's `filesChanged` recorded.
    setOnCallEnd((hash, end) => { ends.push({ hash, ...end }); hintMountsTouched(hash, end, (h) => hints.push(h)); });
});

// --- which calls hint, and whom ---

test("a call whose cwd is in a listed root hints that session once; another session that listed the same root hears nothing", T, async () => {
    world();
    await open("hint-a", 0); await open("hint-other", 0);
    const r = await shRun(ctxFor("hint-a"), [["ls"]]);
    assert.ok("ok" in r, JSON.stringify(r));
    settled();
    assert.deepEqual(hints, ["hint-a"]);
});

test("no hint: roots given but never listed, only another root listed, or the panel released", T, async () => {
    const { a, b } = world();
    await panelMounts.roots("quiet-1");
    await open("quiet-2", 1);
    await open("quiet-3", 0); await panelMounts.release("quiet-3");
    for (const h of ["quiet-1", "quiet-2", "quiet-3"]) assert.ok("ok" in await shRun(ctxFor(h), [["ls"]]));
    settled();
    assert.deepEqual(ends.map((e) => e.dirs), [[a], [a], [a]], "positive control: every call reported its end");
    assert.deepEqual(hints, []);
    // The second session's root is hinted by a call that runs there.
    assert.ok("ok" in await shRun(ctxFor("quiet-2"), [["ls"], { cwd: b }]));
    settled();
    assert.deepEqual(hints, ["quiet-2"]);
});

test("a call that never starts reports no end", T, async () => {
    world({ refuse: { start: "Internal" } });
    await open("nostart", 0);
    const r = await shRun(ctxFor("nostart"), [["ls"]]);
    assert.ok("error" in r, JSON.stringify(r));
    settled();
    assert.deepEqual([ends, hints], [[], []]);
});

// --- which ends count: only those of a call that started ---

/** Run a program nothing describes, so it asks, and do `answer(key, ctl)` when its card is up. */
async function asked(runId, answer) {
    const ctl = new AbortController();
    let up = 0;
    const unhost = hostAsks({ runId, unattended: false, routing: "ui", signal: ctl.signal, stepOf: () => 1, running: () => true, waitMs: 5000,
        emit: (seq, asks) => { const p = asks.find((a) => a.state === "pending"); if (p && !up++) queueMicrotask(() => answer(approvalKey(runId, seq, p.id), ctl)); } });
    try { return { r: await shRun(ctxFor(runId, { signal: ctl.signal }), [["frobnicate", "x"]]), up }; } finally { unhost(); }
}

test("a refused call sends no hint: the person declines its card, and the same call approved sends one", T, async () => {
    const { host } = world();
    await open("declined", 0);
    const no = await asked("declined", (key) => resolveApproval(key, { approved: false, source: "user" }));
    assert.deepEqual([no.up, no.r.code], [1, "Denied"], JSON.stringify(no.r));
    settled();
    assert.deepEqual([ends, hints, host.names().includes("start")], [[], [], false]);
    const yes = await asked("declined", (key) => resolveApproval(key, { approved: true, source: "user" }));
    assert.ok("ok" in yes.r, JSON.stringify(yes.r));
    settled();
    assert.deepEqual(hints, ["declined"], "positive control");
});

test("a call cancelled while its card waits sends no hint", T, async () => {
    const { host } = world();
    await open("cancelled", 0);
    const { r, up } = await asked("cancelled", (_key, ctl) => ctl.abort());
    assert.deepEqual([up, r.code], [1, "Denied"], JSON.stringify(r));
    settled();
    assert.deepEqual([ends, hints, host.names().includes("start")], [[], [], false]);
});

test("a call that needs no card, cancelled before it starts, sends no hint", T, async () => {
    const { host } = world();
    await open("stopped", 0);
    const r = await shRun(ctxFor("stopped", { signal: AbortSignal.abort() }), [["ls"]]);
    assert.deepEqual([r.code, r.error], ["Denied", "ml.sh: the run was cancelled"]);
    settled();
    assert.deepEqual([ends, hints, host.names().includes("start")], [[], [], false]);
});

test("a call nobody can approve sends no hint", T, async () => {
    const { host } = world();
    await open("unasked", 0);
    const r = await shRun(ctxFor("unasked"), [["frobnicate", "x"]]);
    assert.equal(r.code, "Denied", JSON.stringify(r));
    settled();
    assert.deepEqual([ends, hints, host.names().includes("start")], [[], [], false]);
});

test("a call that ran and failed sends one hint", T, async () => {
    world({ done: () => ({ out: "", err: "no", code: 2 }) });
    await open("failed", 0);
    const r = await shRun(ctxFor("failed"), [["ls"]]);
    assert.deepEqual([r.ok?.ok, r.ok?.code], [false, 2], JSON.stringify(r));
    settled();
    assert.deepEqual(hints, ["failed"]);
});

test("a call cancelled after it started sends one hint: what it wrote before then is on disk", T, async () => {
    const w = world({ hold: true });
    await open("killed", 0);
    const ctl = new AbortController();
    const p = shRun(ctxFor("killed", { signal: ctl.signal }), [["ls"]]);
    await until(() => w.held.length);
    ctl.abort();
    await until(() => w.host.names().includes("cancel"));
    w.finish();
    await p;
    settled();
    assert.deepEqual(hints, ["killed"]);
});

// --- when: at the real end, however it ends ---

test("a detached call hints at its end, not at its detach", T, async () => {
    const w = world({ hold: true });
    await open("detached", 0);
    runInboxes.set("detached", { tabId: 7, queue: [] }); openTasks("detached", () => {});
    const r = await shRun(ctxFor("detached"), [["ls"], { expectMs: 40 }]);
    assert.equal(r.code, "Detached", JSON.stringify(r));
    settled();
    assert.deepEqual([ends.length, hints], [0, []]);
    w.finish();
    await until(() => windows.length);
    settled();
    assert.deepEqual(hints, ["detached"]);
    await endTasks("detached");
});

test("a host that goes away mid-call still hints: what the call wrote before then is on disk", T, async () => {
    const w = world({ hold: true });
    await open("gone", 0);
    const p = shRun(ctxFor("gone"), [["ls"]]);
    await until(() => w.held.length);
    w.exit();
    assert.ok("error" in await p);
    settled();
    assert.deepEqual(hints, ["gone"]);
});

test("many calls inside one window are one hint, and a call after it is another", T, async () => {
    world();
    await open("burst", 0);
    const hint = (h) => hints.push(h), end = { dirs: [sync.shellRoots[0]], writes: [] };
    for (let i = 0; i < 20; i++) hintMountsTouched("burst", end, hint);
    assert.equal(windows.length, 1, "one window, of MOUNT_HINT_MS");
    assert.deepEqual(hints, [], "it waits out the window, so the last call's change is on disk when the panel lists");
    settled();
    assert.deepEqual(hints, ["burst"]);
    hintMountsTouched("burst", end, hint);
    settled();
    assert.deepEqual(hints, ["burst", "burst"]);
});

test("a hook that throws never fails the call", T, async () => {
    world();
    setOnCallEnd(() => { throw new Error("hint broke"); });
    assert.ok("ok" in await shRun(ctxFor("throws"), [["ls"]]));
});

// --- where: what a call's end names ---

test("the end names the cwd, the repository `git -C` acts in, and the paths given to write with a symlink's own place", T, async () => {
    const w = world({ facts: (args) => ({
        argv: args.argv, program: { path: `/usr/bin/${args.argv[0]}`, inRoot: false, fingerprint: "1:2:3:4" },
        cwd: { path: args.cwd, inRoot: true }, env: { set: [], secrets: [], free: true },
        repo: args.argv[0] === "git" ? { root: "/w/other-repo", reasons: [] } : null, repoConfigRunsCode: args.argv[0] === "git" ? false : null,
        paths: (args.pathArgs ?? []).map((p) => ({ arg: p.arg, given: args.argv[p.arg], path: `/real/${args.argv[p.arg]}`, link: `/links/${args.argv[p.arg]}`, inRoot: true, secret: false, exists: true })),
        effects: "unknown", mode: "host", sandboxed: true, placement: "host-sandbox",
    }) });
    const allow = addGlobalPolicy({ consumer: "sh", effect: "allow", source: "() => true", label: "test: every call" });
    try {
        for (const argv of [["cp", "src.txt", "dst.txt"], ["git", "-C", "/w/other-repo", "status"]]) assert.ok("ok" in await shRun(ctxFor("where"), [argv]), argv.join(" "));
    } finally { removePolicy(allow.id); }
    assert.deepEqual(ends, [
        { hash: "where", dirs: [w.a], writes: ["/real/dst.txt", "/links/dst.txt"] },
        { hash: "where", dirs: [w.a, "/w/other-repo"], writes: [] },
    ]);
});

test("touches: a root holds itself and what is under it, never a sibling that shares its prefix, and counts after the mount cap drops its token, until the panel is released", T, async () => {
    const { a } = world();
    await open("under", 0);
    const t = (dirs, writes = []) => panelMounts.touches("under", dirs, writes);
    assert.deepEqual([t([a]), t([`${a}/sub`]), t([], [`${a}/x.txt`])], [true, true, true]);
    assert.deepEqual([t([`${a}-old`]), t([], [`${a}x`]), t(["/w"]), t([])], [false, false, false, false]);
    assert.equal(panelMounts.touches("never-listed", [a], []), false, "a session that listed nothing hears nothing of another's folder");
    const [{ token }] = await panelMounts.roots("under");
    for (let i = 0; i < PANEL_MOUNTS_MAX; i++) await open(`cap-${i}`, 0);
    assert.equal((await panelMounts.list("under", token, "", {})).fail, "invalid", "the cap dropped the token");
    assert.equal(t([`${a}/sub`]), true);
    await panelMounts.release("under");
    assert.equal(t([`${a}/sub`]), false);
    for (let i = 0; i < PANEL_MOUNTS_MAX; i++) await panelMounts.release(`cap-${i}`);
});

test("ml.sh.put: a committed put hints for the file it landed; one whose commit is refused reports no end", T, async () => {
    const put = async (hash) => {
        const row = await storeHeld(new Blob(["abc"]), "bytes", "x.txt", hash);
        const file = { name: "x.txt", type: "text/plain", bytes: 3, sha256: "0", data: row.key };
        return shPut(ctxFor(hash, { origin: () => ({}), tokens: { files: { resolve: () => ({ file }) } } }), ["@file:aaaaaa", "x.txt"]);
    };
    const { a } = world();
    await open("put-ok", 0);
    const r = await put("put-ok");
    assert.ok("ok" in r, JSON.stringify(r));
    settled();
    assert.deepEqual([ends, hints], [[{ hash: "put-ok", dirs: [], writes: [`${a}/in/x.txt`] }], ["put-ok"]]);

    world({ commitError: "Exists" });
    await open("put-no", 0);
    assert.ok("error" in await put("put-no"));
    settled();
    assert.deepEqual([ends.length, hints], [1, ["put-ok"]]);
});

test("ml.sh.put of a file the person deleted says so and sends nothing; a handle the run never held stays unknown", T, async () => {
    world();
    const files = new FileShelf();
    files.nameShown = (n) => n;
    files.noteDeleted({ id: "aaaaaa1", name: "x.txt", size: 3, turn: 1, at: Date.UTC(2026, 11, 25, 14, 3), by: "person" });
    const put = (ref) => shPut(ctxFor("put-gone", { origin: () => ({}), tokens: { files } }), [ref, "x.txt"]);
    assert.equal((await put("@file:aaaaaa1")).error, "ml.sh.put: '/files/attached/aaaaaa1/x.txt' was deleted at 2026-12-25 14:03 UTC by the person; its contents are gone.");
    assert.equal((await put("@file:bbbbbb2")).error, "ml.sh.put: ValueMissing: @file:bbbbbb2 is not a file this run holds");
    assert.deepEqual(ends, []);
});

// --- what the event carries, on every route ---

test("the whole event a call's end sends, to a page's port, to the hub's sink and through the hub's frame, is its type and its session", T, async () => {
    const HASH = "c0de0077", want = { type: "files-changed", session: { runtime: "local", hash: HASH } };
    const server = new SessionServer(new SessionIndex({ runtime: "local", spawn: "w1" }), { runtime: () => ({ id: "local" }), command: async () => ({ ok: true, data: {} }) });
    server.ingest({ kind: "agent", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, task: "t", model: "m", maxSteps: 3, config: null }, { tabId: 1, trusted: true });
    const posted = [], sunk = [];
    let listen;
    server.attach({ postMessage: (m) => posted.push(m), onMessage: { addListener: (f) => { listen = f; } }, onDisconnect: { addListener() {} }, disconnect() {} });
    listen({ type: "events", sub: 1, hash: HASH });
    server.watch({ index() {}, stream: (hash, m) => sunk.push([hash, m]) });
    posted.length = sunk.length = 0;
    world();
    await open(HASH, 0);
    setOnCallEnd((hash, end) => hintMountsTouched(hash, end, (h) => server.filesChanged(h)));
    assert.ok("ok" in await shRun(ctxFor(HASH), [["ls"]]));
    settled();
    assert.deepEqual(posted, [{ type: "stream", sub: 1, message: want }]);
    assert.deepEqual(sunk, [[HASH, want]]);
    assert.equal(new TextDecoder().decode(encodeStreamFrame(sunk[0][1])), JSON.stringify(want), "the bytes sealed for a hub subscriber");
    assert.deepEqual(decodeStreamFrame(encodeStreamFrame(sunk[0][1])), want);
});

// --- the built worker: from a cell's call to the page that shows the folder ---

test("the built worker: a cell's ml.sh.run sends the page that listed the root one files-changed with no dirs", T, async () => {
    world();
    let heard, before, want, r, failed;
    await wireRun(async (wire, bg) => { try {
        // The offscreen document, played for the shelf's own listing.
        const send = bg.context.chrome.runtime.sendMessage;
        bg.context.chrome.runtime.sendMessage = async (msg, ...rest) => (msg?.type === "FILES_LIST" ? { ok: { entries: [], count: { attached: 0, agent: 0 } } } : send(msg, ...rest));
        // The built worker's own window ends on the next tick: no real wait, and a hint wrongly due still arrives.
        const later = bg.context.setTimeout;
        bg.context.setTimeout = (f, ms, ...a) => later(f, ms === MOUNT_HINT_MS ? 0 : ms, ...a);
        const port = bg.connect("ml-sessions", { url: "chrome-extension://test/sidebar/chat.html" });
        const hash = wire.run, session = { runtime: "local", hash };
        let id = 0;
        const cmd = async (command) => {
            const mine = ++id;
            port.send({ type: "cmd", id: mine, command });
            const got = () => port.messages.find((m) => m.type === "result" && m.id === mine);
            await until(got);
            return JSON.parse(JSON.stringify(got().result));
        };
        const hints = () => port.messages.filter((m) => m.type === "stream" && m.message?.type === "files-changed").map((m) => JSON.parse(JSON.stringify(m.message)));
        port.send({ type: "events", sub: 1, hash });
        const top = await cmd({ type: "files.list", session, path: "" });
        const mount = top.data?.mounts?.[0]?.token;
        assert.ok(mount, JSON.stringify(top));
        r = await wireCall(bg, wire, "sh.run", [["ls"]]);
        await sleep(20);
        before = hints();
        const listed = await cmd({ type: "files.list", session, path: "", mount });
        assert.equal(listed.ok, true, JSON.stringify(listed));
        // Set before the wait: with no hint sent, the run ends before `until` times out, and `heard` stays undefined.
        want = [{ type: "files-changed", session }];
        r = await wireCall(bg, wire, "sh.run", [["ls"]]);
        await until(() => hints().length);
        heard = hints();
    } catch (e) { failed = e; } }, { calls: [{ name: "python_exec", args: { code: "await ml.sh.run(['ls'])" } }], configExtra: { shellEnabled: true, shellRoots: sync.shellRoots }, onNative: (n, e) => native(n, e) });
    assert.ifError(failed);
    assert.equal(r?.value?.ok, true, JSON.stringify(r));
    assert.deepEqual(before, [], "a root that was only offered is not one the page shows");
    assert.deepEqual(heard, want, "the whole event: its type and its session");
});
