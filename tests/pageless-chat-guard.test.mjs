// pageless-chat-guard.test.mjs — a page's own session is never the worker's pageless chat (src/session/session-commands.ts,
// `pagelessChat`). A session filed under a `pg_` key (PAGE_KEY_PREFIX) is the page's: `session.send` and `session.model`
// from the extension must not rehydrate it from `ml_session_<key>`, send it to the model, or write its model, even
// when its index row is a chat with no page behind it (a sender whose tab reports no url files exactly that).
// A chat the worker hosts, under a non-`pg_` hash, still sends and still takes a model, before and after an eviction.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, streamResponse, loadBackground, pageKey } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 15000 };
const A = "https://alpha.test";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const PAGE = { url: "chrome-extension://test/chat.html" };
const flush = async (n = 6) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
const json = (v) => JSON.parse(JSON.stringify(v ?? null));
/** A page's frame whose tab reports no url: its chat is filed with no page. */
const urlless = () => ({ tab: { id: 7 }, url: `${A}/`, origin: A, frameId: 0 });
const HASH = "ab12cd34";
const KEY = pageKey(A, HASH);

/** A background over `idb` and `seed` storage, with the sessions port open and `cmd(command)` resolving to its result. */
function world({ idb = new IDBFactory(), local = {}, session } = {}) {
    const turns = [];
    const bg = loadBackground({
        config, siteGate: true, indexedDB: idb,
        local: { ml_site_schema: 2, ml_site_always: [A], ml_site_agents: { [A]: "always" }, ...local },
        ...(session ? { session } : {}),
        openTabs: [{ id: 7, url: `${A}/`, title: "A" }],
        onFetch: (call) => {
            if (!/chat\/completions/.test(call.url)) return jsonResponse({ data: [{ id: "default-model" }, { id: "m" }, { id: "m2" }] });
            turns.push(call.body.model);
            const text = `answer ${turns.length}`;
            return call.body.stream ? streamResponse([`data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`, "data: [DONE]\n\n"]) : jsonResponse({ choices: [{ message: { content: text } }] });
        },
    });
    const port = bg.connect("ml-sessions", PAGE);
    port.send({ type: "sessions" });
    let n = 0;
    const cmd = async (command) => {
        const id = ++n;
        port.send({ type: "cmd", id, command });
        for (let i = 0; i < 200; i++) { const r = port.messages.find((m) => m.type === "result" && m.id === id); if (r) return json(r.result); await flush(); }
        return null;
    };
    const rows = () => {
        const map = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { map.clear(); for (const s of u.sessions) map.set(s.id.hash, s); }
            else if (u.type === "upsert") map.set(u.session.id.hash, u.session);
            else if (u.type === "remove") map.delete(u.id.hash);
        }
        return map;
    };
    return { bg, idb, turns, cmd, rows };
}
/** Carry a worker's storage to a fresh one, as an eviction does. */
const evicted = (w) => world({ idb: w.idb, local: json(w.bg.localStore), session: json(w.bg.sessionStore) });

/** A page's chat from a urlless sender: filed (ML_DEBUG_EVENT kind "chat"), then saved (SAVE_SESSION). */
async function pageChat(w) {
    await w.bg.send({ type: "ML_DEBUG_EVENT", event: { kind: "chat", id: HASH, ts: 1, save: false, session: { hash: HASH, turn: 0 }, request: { model: "m", messages: [{ role: "user", content: "hi" }] }, config: {} } }, urlless());
    await flush(20);
    const saved = await w.bg.send({ type: "SAVE_SESSION", payload: { hash: HASH, session: { hash: HASH, messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "hello" }], model: "m", save: true } } }, urlless());
    await flush(20);
    return saved;
}
/** What the person is told: the page-session answers, as the non-pageless paths give them. */
const SEND_REFUSED = { ok: false, error: { code: "unavailable", message: "the page this session ran on is not reachable (reloaded, or the extension cannot run there)" } };
/** The same session once the worker has forgotten its tab (a fresh worker): the route ends at no tab. */
const SEND_NO_TAB = { ok: false, error: { code: "unavailable", message: "the tab this session ran on is closed" } };
const MODEL_REFUSED = { ok: false, error: { code: "unsupported", message: "this session's model belongs to the page that runs it" } };
const id = (hash) => ({ runtime: "local", hash });

// --- a page's chat is never the worker's pageless chat ---

test("premise: a urlless sender's chat is filed under a pg_ key, as a chat with no page, and its record is saved", T, async () => {
    const w = world();
    assert.equal((await pageChat(w))?.data, true);
    const row = w.rows().get(KEY);
    assert.equal(row?.kind, "chat");
    assert.equal(row?.page, undefined);
    assert.equal(json(w.bg.localStore[`ml_session_${KEY}`])?.model, "m");
});

test("session.send to a page's chat filed with no page reaches no model and is refused as a page's session", T, async () => {
    const w = world();
    await pageChat(w);
    const r = await w.cmd({ type: "session.send", session: id(KEY), text: "and now?" });
    await flush(40);
    assert.equal(w.turns.length, 0, "no model call");
    assert.deepEqual(r, SEND_REFUSED);
});

test("session.model on a page's chat filed with no page answers that the model is the page's, and writes nothing", T, async () => {
    const w = world();
    await pageChat(w);
    const before = json(w.bg.localStore[`ml_session_${KEY}`]);
    const r = await w.cmd({ type: "session.model", session: id(KEY), model: "m2" });
    await flush(20);
    assert.deepEqual(r, MODEL_REFUSED);
    assert.deepEqual(json(w.bg.localStore[`ml_session_${KEY}`]), before, "the record's model is untouched");
    assert.equal(w.rows().get(KEY).model === "m2", false, "and so is the row's");
});

test("session.resume and session.cancel on a page's chat filed with no page are refused as a page's session, and reach no model", T, async () => {
    const w = world();
    await pageChat(w);
    const resumed = await w.cmd({ type: "session.resume", session: id(KEY), target: { kind: "detached" } });
    const cancelled = await w.cmd({ type: "session.cancel", session: id(KEY) });
    await flush(20);
    // The row is still open (a chat event with no end), so both take the run paths' answers for a session in flight.
    assert.deepEqual(resumed, { ok: false, error: { code: "conflict", message: "that session is still going; it does not need resuming" } });
    assert.deepEqual(cancelled, { ok: false, error: { code: "unavailable", message: "the page this session runs on did not answer; it may still be loading" } });
    assert.equal(w.turns.length, 0, "no model call");
});

test("CONTROL: a chat the worker hosts sends and takes a model for its next turn", T, async () => {
    const w = world();
    const started = await w.cmd({ type: "chat.start", runtime: "local", text: "hello", model: "m" });
    const hash = started.data.session.hash;
    assert.equal(hash.startsWith("pg_"), false);
    for (let i = 0; i < 100 && w.turns.length < 1; i++) await flush();
    await flush(50);
    assert.deepEqual(await w.cmd({ type: "session.model", session: id(hash), model: "m2" }), { ok: true, data: { model: "m2", applies: "next-turn" } });
    assert.equal((await w.cmd({ type: "session.send", session: id(hash), text: "and now?" })).ok, true);
    for (let i = 0; i < 100 && w.turns.length < 2; i++) await flush();
    assert.deepEqual(w.turns, ["m", "m2"]);
});

test("CONTROL: a worker chat rehydrated after an eviction from its stored row still sends and takes a model", T, async () => {
    const first = world();
    const hash = (await first.cmd({ type: "chat.start", runtime: "local", text: "hello", model: "m" })).data.session.hash;
    for (let i = 0; i < 100 && first.turns.length < 1; i++) await flush();
    await flush(50);
    for (let i = 0; i < 100 && !(`ml_session_${hash}` in first.bg.localStore); i++) await flush();
    assert.ok(`ml_session_${hash}` in first.bg.localStore, "premise: the turn was saved");
    const after = evicted(first);
    await flush(20);
    assert.equal(after.rows().get(hash)?.kind, "chat", "premise: the row survived");
    assert.deepEqual(await after.cmd({ type: "session.model", session: id(hash), model: "m2" }), { ok: true, data: { model: "m2", applies: "next-turn" } });
    assert.equal((await after.cmd({ type: "session.send", session: id(hash), text: "and now?" })).ok, true);
    for (let i = 0; i < 100 && after.turns.length < 1; i++) await flush();
    assert.deepEqual(after.turns, ["m2"]);
});

test("UPGRADE: a pg_ chat row with no page, as an old build left it, is listed after an eviction and is not rehydrated by send or model", T, async () => {
    const first = world();
    await pageChat(first);
    const after = evicted(first);
    await flush(30);
    const stored = json(after.bg.localStore[`ml_session_${KEY}`]);
    assert.equal(after.rows().get(KEY)?.kind, "chat", "premise: listed");
    assert.equal(after.rows().get(KEY)?.page, undefined, "premise: no page");
    const model = await after.cmd({ type: "session.model", session: id(KEY), model: "m2" });
    const send = await after.cmd({ type: "session.send", session: id(KEY), text: "and now?" });
    await flush(40);
    assert.equal(after.turns.length, 0, "no model call");
    assert.deepEqual(model, MODEL_REFUSED);
    assert.deepEqual(send, SEND_NO_TAB);
    assert.deepEqual(json(after.bg.localStore[`ml_session_${KEY}`]), stored, "the record is untouched");
    assert.equal(after.rows().get(KEY)?.kind, "chat", "and the row is still listed");
});
