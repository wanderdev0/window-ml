// command-before-readback.test.mjs — a command that reaches a new worker before its saved session rows are read back
// (`sessionsLoaded`, src/sw/sw-sessions.ts) is answered as one that arrives after. Real bundle (`dist/background.js` in
// node:vm, tests/helpers.js `loadBackground`); an eviction is a new worker over the storage the last one left.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, pageKey } = require("./helpers");
const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
globalThis.IDBKeyRange ??= IDBKeyRange;
const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");

const T = { timeout: 30000 };
const HASH = "saved001";
const SESSION = { runtime: "local", hash: HASH };
const CHAT = { url: "chrome-extension://test/chat.html" };
async function until(done, cap = 800) { for (let i = 0; i < cap && !done(); i++) await new Promise((r) => setTimeout(r, 5)); return done(); }

/**
 * A worker just started over one saved, finished run, its page's port open and nothing yet awaited.
 * `hold` is a promise the read of its runs waits for; `unreadable` makes every open of the saved sessions' database fail.
 */
async function started({ hold, unreadable = false } = {}) {
    const idb = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(idb));
    const now = Date.now();
    await store.restoreSession(
        { id: SESSION, kind: "agent", status: "done", task: "probe", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true },
        [{ kind: "agent", id: HASH, ts: now, save: true, session: { hash: HASH, turn: 0 }, task: "probe", model: "m" }],
        { kind: "agent", messages: [{ role: "user", content: "probe" }, { role: "assistant", content: "done" }],
            payload: { runId: HASH, task: "probe", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, builtBy: "worker", autoApprovePython: false, autoApproveReadonly: false, surface: "off", rebuild: { builtBy: "worker" } } }, now);
    await store.flush();
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        indexedDB: unreadable ? { open() { throw new Error("the database cannot be opened"); }, deleteDatabase: (n) => idb.deleteDatabase(n), cmp: (a, b) => idb.cmp(a, b) } : idb,
        alarms: true, ...(hold ? { holdRestore: hold } : {}),
        onFetch: async (call) => jsonResponse(call.url.endsWith("/api/models") ? { data: [{ id: "m" }] } : call.url.includes("/chat/completions") ? { choices: [{ message: { content: "done" } }] } : {}),
    });
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    const listed = () => port.messages.some((m) => m.type === "index" && (m.update.type === "snapshot" ? m.update.sessions : [m.update.session]).some((s) => s?.id.hash === HASH));
    let id = 0;
    const command = async (c) => {
        const mine = ++id;
        port.send({ type: "cmd", id: mine, command: c });
        const answer = () => port.messages.find((m) => m.type === "result" && m.id === mine);
        assert.ok(await until(answer), `answered: ${c.type}`);
        return structuredClone(answer().result);
    };
    const turns = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    return { bg, port, listed, command, turns };
}

/** A promise and the call that settles it. */
function held() { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; }

const brief = (r) => (r.ok ? { ok: true, sessions: r.data?.sessions?.map((s) => s.id.hash), events: r.data?.events?.length } : { ok: false, code: r.error.code, message: r.error.message });

const COMMANDS = [
    { type: "session.resume", session: SESSION, target: { kind: "detached" } },
    { type: "session.send", session: SESSION, text: "hello" },
    { type: "session.send", session: SESSION, text: "hello", idempotencyKey: "k1" },
    { type: "session.rename", session: SESSION, title: "New" },
    { type: "session.pin", session: SESSION, pinned: true },
    { type: "session.cancel", session: SESSION },
    { type: "session.backfill", session: SESSION },
    { type: "session.delete", session: SESSION },
    { type: "session.unarchive", session: SESSION },
    { type: "tab.screenshot", runtime: "local", target: { session: SESSION } },
    { type: "sessions.list", runtime: "local" },
    { type: "sessions.search", runtime: "local", query: "probe" },
];

// --- the same answer before the rows are read back as after ---

for (const c of COMMANDS) {
    test(`${c.type}${c.idempotencyKey ? " with a key" : ""}: sent as the worker starts, it is answered as after the read-back`, T, async () => {
        const late = await started();
        assert.ok(await until(late.listed), "the fixture: the worker lists the saved run");
        const after = brief(await late.command(c));
        const early = await started();
        assert.equal(early.listed(), false, "the fixture: not read back yet");
        assert.deepEqual(brief(await early.command(c)), after);
    });
}

test("a page's subscription sent as the worker starts gets the saved events", T, async () => {
    const w = await started();
    assert.equal(w.listed(), false, "the fixture: not read back yet");
    w.port.send({ type: "events", sub: 1, hash: HASH });
    const events = () => w.port.messages.filter((m) => m.type === "stream" && m.sub === 1 && m.message.type === "event");
    assert.ok(await until(w.listed), "the rows are read back");
    assert.ok(await until(() => events().length > 0, 200), "the saved event is sent");
});

// --- while the read-back takes its time ---

const STARTING = { ok: false, error: { code: "unavailable", message: "the extension's worker is still starting" } };
const RESUME = { type: "session.resume", session: SESSION, target: { kind: "detached" } };

test("past the bound a command is answered that the worker is still starting; it was not run, and the same key runs once the rows are back", T, async () => {
    const { promise, release } = held();
    const w = await started({ hold: promise });
    const real = w.bg.context.setTimeout;
    const bounds = [];
    w.bg.context.setTimeout = (fn, ms, ...a) => { if (ms === 10_000) { bounds.push(ms); ms = 20; } return real(fn, ms, ...a); };
    const send = { type: "chat.start", runtime: "local", text: "hello", idempotencyKey: "k-late" };
    assert.deepEqual(await w.command(send), STARTING);
    assert.equal(bounds.length, 1, "the fixture: the bound's own timer passed");
    assert.equal(w.turns().length, 0, "nothing ran");
    release();
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(w.turns().length, 0, "the read-back settling later runs nothing either");
    const again = await w.command(send);
    assert.equal(again.ok, true, JSON.stringify(again));
    assert.ok(await until(() => w.turns().length === 1), "the retry ran");
});

test("two commands with one key sent as the worker starts run once, and both get the one answer", T, async () => {
    const { promise, release } = held();
    const w = await started({ hold: promise });
    const send = { type: "chat.start", runtime: "local", text: "hello", idempotencyKey: "k-twice" };
    const both = [w.command(send), w.command(send)];
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(w.turns().length, 0, "both wait");
    release();
    const [a, b] = await Promise.all(both);
    assert.equal(a.ok, true, JSON.stringify(a));
    assert.deepEqual(a, b);
    assert.ok(await until(() => w.turns().length > 0));
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(w.turns().length, 1);
});

test("a command that reads no session is answered while the read-back is held", T, async () => {
    const w = await started({ hold: new Promise(() => {}) });
    for (const type of ["runtime.info", "tabs.list", "models.list"]) {
        const r = await w.command({ type, runtime: "local" });
        assert.equal(r.ok, true, `${type}: ${JSON.stringify(r)}`);
    }
});

test("a subscription dropped while it waited is sent nothing", T, async () => {
    const { promise, release } = held();
    const w = await started({ hold: promise });
    const real = w.bg.context.setTimeout;
    w.bg.context.setTimeout = (fn, ms, ...a) => real(fn, ms === 10_000 ? 20 : ms, ...a);
    w.port.send({ type: "events", sub: 1, hash: HASH });
    w.port.send({ type: "events", sub: 2, hash: HASH });
    w.port.send({ type: "unsub", sub: 1 });
    // Past a command's bound it still waits: it has no answer to be given.
    await new Promise((r) => setTimeout(r, 100));
    assert.deepEqual(structuredClone(w.port.messages.filter((m) => m.type === "stream")), [], "nothing is sent before the rows are back");
    release();
    const of = (sub) => w.port.messages.filter((m) => m.type === "stream" && m.sub === sub);
    assert.ok(await until(() => of(2).some((m) => m.message.type === "event")), "control: the one kept gets the saved events");
    assert.deepEqual(structuredClone(of(1)), []);
});

test("a run with no tab, live when the worker stopped: a message sent as the next one starts is that run's next turn, once", T, async () => {
    const config = { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" };
    const idb = new IDBFactory();
    // The first worker's model never answers: its run is live when it stops.
    const first = loadBackground({ config, indexedDB: idb, alarms: true, onFetch: async (c) => (c.url.includes("/chat/completions") ? new Promise(() => {}) : jsonResponse({ data: [{ id: "m" }] })) });
    const p1 = first.connect("ml-sessions", CHAT);
    p1.send({ type: "cmd", id: 1, command: { type: "agent.start", runtime: "local", task: "probe", target: { kind: "detached" } } });
    const result = (p, id) => p.messages.find((m) => m.type === "result" && m.id === id)?.result;
    assert.ok(await until(() => result(p1, 1)));
    const session = structuredClone(result(p1, 1).data.session);
    assert.ok(await until(() => first.calls.some((c) => c.url.includes("/chat/completions")) && first.localStore[`ml_bgrun_${session.hash}`]), "the run is live and stored");
    await new Promise((r) => setTimeout(r, 100));
    const { promise, release } = held();
    const next = loadBackground({ config, indexedDB: idb, alarms: true, holdRestore: promise, local: structuredClone(first.localStore), session: structuredClone(first.sessionStore),
        onFetch: async (c) => (c.url.includes("/chat/completions") ? jsonResponse({ choices: [{ message: { content: "done" } }] }) : jsonResponse({ data: [{ id: "m" }] })) });
    const p2 = next.connect("ml-sessions", CHAT);
    p2.send({ type: "cmd", id: 2, command: { type: "session.send", session, text: "and the second thing" } });
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(result(p2, 2), undefined, "it waits for the runs");
    release();
    assert.ok(await until(() => result(p2, 2)));
    assert.deepEqual(structuredClone(result(p2, 2)), { ok: true, data: { mode: "turn" } });
    const asked = () => next.calls.filter((c) => c.url.includes("/chat/completions")).map((c) => JSON.stringify(c.body));
    assert.ok(await until(() => asked().length > 0), "the run goes on");
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(asked().length, 1, "one loop, one request");
    assert.ok(asked()[0].includes("probe") && asked()[0].includes("and the second thing"), "with the run's own history");
});

// --- the saved sessions cannot be read ---

const UNREAD = { ok: false, error: { code: "unavailable", message: "this browser's saved sessions could not be read" } };

test("the saved sessions could not be read: a command on one is told that, never that it does not exist", T, async () => {
    const w = await started({ unreadable: true });
    for (const c of [RESUME, { type: "session.send", session: SESSION, text: "hello" }, { type: "session.rename", session: SESSION, title: "New" }, { type: "session.delete", session: SESSION }, { type: "session.unarchive", session: SESSION }]) {
        assert.deepEqual(await w.command(c), UNREAD, c.type);
    }
    assert.equal((await w.command({ type: "session.rename", session: { runtime: "elsewhere", hash: HASH }, title: "New" })).error.code, "not-found", "another browser's session is not this one's");
});

test("the saved sessions could not be read: a session started since is commanded as ever", T, async () => {
    const w = await started({ unreadable: true });
    const r = await w.command({ type: "chat.start", runtime: "local", text: "hello" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal((await w.command({ type: "session.rename", session: r.data.session, title: "New" })).ok, true);
});

/** What a page's content script passes on for a session of its own, seen while or after the rows are read. Listed under `keyOf(hash)`. */
const keyOf = (hash) => pageKey("https://site.example", hash);
const seen = (w, hash) => void w.bg.send({ type: "ML_DEBUG_EVENT", event: { kind: "agent", id: hash, ts: Date.now(), save: false, session: { hash, turn: 0 }, task: "count the widgets", model: "m" } }, { tab: { id: 7, url: "https://site.example/", title: "Site" }, url: "https://site.example/" });

test("the saved sessions could not be read: list and search answer with what was seen since the start", T, async () => {
    const w = await started({ unreadable: true });
    assert.deepEqual(brief(await w.command({ type: "sessions.list", runtime: "local" })), { ok: true, sessions: [], events: undefined });
    seen(w, "abcd0021");
    assert.ok(await until(() => w.port.messages.some((m) => JSON.stringify(m).includes(keyOf("abcd0021")))), "the fixture: the worker saw it");
    assert.deepEqual(brief(await w.command({ type: "sessions.list", runtime: "local" })).sessions, [keyOf("abcd0021")]);
    assert.deepEqual(brief(await w.command({ type: "sessions.search", runtime: "local", query: "widgets" })).sessions, [keyOf("abcd0021")]);
});

test("the saved sessions could not be read: a subscription waiting on the read is given what was seen since the start", T, async () => {
    const { promise, release } = held();
    const w = await started({ hold: promise, unreadable: true });
    w.port.send({ type: "events", sub: 1, hash: keyOf("abcd0022") });
    seen(w, "abcd0022");
    await new Promise((r) => setTimeout(r, 50));
    const got = () => w.port.messages.filter((m) => m.type === "stream" && m.sub === 1).map((m) => m.message);
    assert.equal(got().length, 0, "it waits for the read");
    release();
    assert.ok(await until(() => got().some((m) => m.type === "backfilled")), "the wait ends with the failed read");
    assert.equal(got().filter((m) => m.type === "event").length, 1, "the event seen meanwhile, once");
});
