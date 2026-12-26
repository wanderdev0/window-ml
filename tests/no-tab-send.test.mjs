// no-tab-send.test.mjs — a person's message to a run with no tab, sent as the chat page sends it (`resumesOnSend`,
// src/chat/grants.ts: a `session.resume` first only when it says so, then `session.send`), after the worker that held the run
// was evicted or the run was released (docs/spec/TABLESS_RUN.md, §As built, part 4). Real bundle
// (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`); an eviction is a second worker over the first's storage.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import { resumesOnSend } from "../src/chat/grants.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const CHAT = { url: "chrome-extension://test/chat.html" };
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 5));
async function until(done, cap = 800) { for (let i = 0; i < cap && !(await done()); i++) await tick(); return done(); }
const RT = { id: "local", online: true, capabilities: { detachedResume: true }, grants: [{ scope: "drive" }, { scope: "watch" }] };
const CLOSED = "the tab this session ran on is closed";

/** One worker: its bundle, its session port, the rows it lists and a way to send it a command. */
function worker({ idb, local, session, openTabs, config = {} }) {
    const script = [];   // tool calls the model makes, one a request; empty, it answers "done"
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", taskNotifyOnly: true, ...config },
        indexedDB: idb, openTabs, alarms: true, ...(local ? { local } : {}), ...(session ? { session } : {}),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const next = script.shift();
            return jsonResponse({ choices: [{ message: next ? { content: "", tool_calls: [{ id: `call-${call.url.length}-${script.length}`, type: "function", function: { name: next.name, arguments: JSON.stringify(next.args) } }] } : { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => (msg.type === "ADOPT_RUN_NOW" ? { pageInfo: "" } : undefined),
    });
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    const rows = () => {
        const out = new Map();
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            const u = m.update;
            if (u.type === "snapshot") { out.clear(); for (const s of u.sessions) out.set(s.id.hash, s); }
            else if (u.type === "upsert") out.set(u.session.id.hash, structuredClone(u.session));
            else if (u.type === "remove") out.delete(u.id.hash);
        }
        return out;
    };
    let ids = 100;
    const command = async (c) => {
        const id = ++ids;
        port.send({ type: "cmd", id, command: c });
        const answered = () => port.messages.find((m) => m.id === id && m.type === "result");
        assert.ok(await until(answered), `the command is answered: ${c.type}`);
        return answered().result;
    };
    const turns = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const idle = (hash) => () => { const s = bg.context.__mlRunStateForTest(); return !s.controllers.includes(hash) && !s.starting.includes(hash); };
    return { bg, rows, command, turns, idle, script };
}

const sessionOf = (hash) => ({ runtime: "local", hash });

/** `session.send` as the chat page does it (host-services.ts `sendToSession`), deciding on the row `seen` it holds. */
async function sendAsClient(w, hash, seen, text = "what came back?") {
    if (resumesOnSend(RT, `local:${hash}`, seen)) {
        const back = await w.command({ type: "session.resume", session: sessionOf(hash), target: { kind: "detached" } });
        if (!back.ok) return back;
    }
    return w.command({ type: "session.send", session: sessionOf(hash), text });
}

/**
 * A run whose first turn has ended and, with `task`, one of whose detached calls has ended with its result unread.
 * `capped`: that turn ended at its step limit. `start: "detached"` has no tab from the start; `"tab"` runs on tab 7, which `closeTab` then closes.
 */
async function ran({ start = "detached", task = true, config, capped = false } = {}) {
    const { IDBFactory } = require("fake-indexeddb");
    const idb = new IDBFactory();
    const openTabs = [{ id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" }];
    const w = worker({ idb, openTabs, config });
    let hash;
    if (capped) w.script.push({ name: "nothing_by_this_name", args: {} });   // its one step is spent on a call
    if (start === "detached") {
        const r = await w.command({ type: "agent.start", runtime: "local", task: "probe", target: { kind: "detached" }, ...(capped ? { maxSteps: 1 } : {}) });
        assert.ok(r.ok, JSON.stringify(r));
        hash = r.data.session.hash;
    } else {
        w.bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
        ({ hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: capped ? 1 : 5 }, { keep: true }));
    }
    assert.ok(await until(() => w.turns().length >= 1 && w.idle(hash)()), "the first turn settles");
    assert.ok(await until(() => w.rows().get(hash)?.saved && w.rows().get(hash)?.status === (capped ? "capped" : "done")), JSON.stringify(w.rows().get(hash)));
    if (task) {
        const t = w.bg.context.__mlDetachTaskForTest(hash, "python_exec");
        t.finish({ text: "THE-CELL-RESULT" });
        assert.ok(await until(() => w.rows().get(hash)?.background?.waiting === 1), JSON.stringify(w.rows().get(hash)));
    }
    const closeTab = async () => {
        openTabs.length = 0; w.bg.closeTab(7);
        assert.ok(await until(() => w.rows().get(hash)?.page?.tabId == null));
    };
    /** The worker evicted and another started over the same storage, once it has listed the row and set its task marks. */
    const evict = async () => {
        await new Promise((r) => setTimeout(r, 100));
        const next = worker({ idb, openTabs, config, local: w.bg.localStore, session: structuredClone(w.bg.sessionStore) });
        assert.ok(await until(() => next.rows().get(hash)), "the new worker lists the row");
        await new Promise((r) => setTimeout(r, 200));
        assert.deepEqual(next.bg.context.__mlRunStateForTest().bgRuns, [], "a settled run is not read back");
        return next;
    };
    return { w, idb, hash, openTabs, closeTab, evict };
}

/** The next turn ran and its request holds the waiting result, once. */
async function assertNextTurn(w, hash, before) {
    assert.ok(await until(() => w.turns().length > before && w.idle(hash)()), "the message started a turn");
    const body = JSON.stringify(w.turns()[before].body);
    assert.equal(body.split("THE-CELL-RESULT").length - 1, 1, "the waiting result is in the request, once");
    assert.ok(body.includes("what came back?"), "with the person's message");
    assert.ok(await until(() => !w.rows().get(hash)?.background?.waiting), "the result is read");
}

// --- a message to a run with no tab that the worker no longer holds (an eviction) ---

for (const start of ["detached", "tab"]) {
    test(`evicted, a waiting result, ${start === "tab" ? "its tab closed" : "started with no tab"}: the row says noTab and the message starts the next turn with the result`, T, async () => {
        const r = await ran({ start });
        if (start === "tab") await r.closeTab();
        const w = await r.evict();
        const row = w.rows().get(r.hash);
        assert.equal(row.background?.noTab, true, JSON.stringify(row));
        const sent = await sendAsClient(w, r.hash, row);
        assert.deepEqual(sent, { ok: true, data: { mode: "turn" } });
        await assertNextTurn(w, r.hash, 0);
        assert.ok(JSON.stringify(w.turns()[0].body).includes("[this session was resumed with no tab"), "told it has no tab, by the worker's hold");
    });
}

// --- Continue on a run with no tab that the worker no longer holds ---

test("evicted, stopped at its step limit with a waiting result, no tab: Continue goes on with the result", T, async () => {
    const r = await ran({ capped: true });
    const w = await r.evict();
    assert.equal(w.rows().get(r.hash).background?.noTab, true, JSON.stringify(w.rows().get(r.hash)));
    assert.equal(w.rows().get(r.hash).status, "capped");
    assert.deepEqual(structuredClone(await w.command({ type: "session.continue", session: sessionOf(r.hash) })), { ok: true, data: {} });
    assert.ok(await until(() => w.turns().length > 0 && w.idle(r.hash)()), "the run goes on");
    assert.equal(JSON.stringify(w.turns()[0].body).split("THE-CELL-RESULT").length - 1, 1, "the waiting result is in the request, once");
});

test("evicted, stopped at its step limit, no tab, its last page covered by privacy mode: Continue goes on, and is told of no page", T, async () => {
    const r = await ran({ start: "tab", capped: true });
    await r.closeTab();
    r.w.bg.setLocal({ privacyMode: { all: true, tabs: [] } });
    const w = await r.evict();
    assert.equal(w.rows().get(r.hash).background?.noTab, true, JSON.stringify(w.rows().get(r.hash)));
    assert.deepEqual(structuredClone(await w.command({ type: "session.continue", session: sessionOf(r.hash) })), { ok: true, data: {} });
    assert.ok(await until(() => w.turns().length > 0 && w.idle(r.hash)()), "the run goes on");
    const note = /\[this session was resumed with no tab[^\]]*\]/.exec(JSON.stringify(w.turns()[0].body.messages))?.[0];
    assert.ok(note, JSON.stringify(w.turns()[0].body.messages));
    assert.ok(!note.includes("site.example"), "the note names no page");
});

// --- the same after the run's release (closedRunGraceMin) ---

for (const start of ["detached", "tab"]) {
    test(`released, a waiting result, ${start === "tab" ? "its tab closed" : "started with no tab"}: the message starts the next turn with the result`, T, async () => {
        const r = await ran({ start, config: { closedRunGraceMin: 0 } });
        if (start === "tab") await r.closeTab();
        else assert.ok((await r.w.command({ type: "session.release", session: sessionOf(r.hash) })).ok);
        await new Promise((res) => setTimeout(res, 200));
        const before = r.w.turns().length;
        const sent = await sendAsClient(r.w, r.hash, r.w.rows().get(r.hash));
        assert.deepEqual(sent, { ok: true, data: { mode: "turn" } });
        await assertNextTurn(r.w, r.hash, before);
    });
}

test("after an update: a stored row today's code left saying noTab, with no task table, is sendable from the row the new worker lists", T, async () => {
    const { IDBFactory, IDBKeyRange } = require("fake-indexeddb");
    globalThis.IDBKeyRange ??= IDBKeyRange;
    const { SessionStore, indexedDbBackend } = await import("../src/session/session-store.ts");
    const idb = new IDBFactory();
    const store = new SessionStore(indexedDbBackend(idb));
    const hash = "upgr0001", now = Date.now();
    const summary = { id: sessionOf(hash), kind: "agent", status: "done", createdTs: now, lastTs: now, pendingApprovals: 0, saved: true, background: { running: 0, waiting: 1, noTab: true } };
    await store.restoreSession(summary, [{ kind: "agent", id: hash, ts: now, save: true, session: { hash, turn: 0 }, task: "probe", model: "m" }],
        { kind: "agent", messages: [{ role: "user", content: "probe" }, { role: "assistant", content: "done" }],
            payload: { runId: hash, task: "probe", systemPrompt: "S", tools: [], model: "m", think: null, maxSteps: 5, builtBy: "worker", autoApprovePython: false, autoApproveReadonly: false, surface: "off", rebuild: { builtBy: "worker" } } }, now);
    await store.flush();

    // An update empties storage.session: the task table is gone, so the row's marker has nothing behind it.
    const w = worker({ idb, openTabs: [], session: {} });
    assert.ok(await until(() => w.rows().get(hash) && !w.rows().get(hash).background), JSON.stringify(w.rows().get(hash)));
    assert.deepEqual(await sendAsClient(w, hash, w.rows().get(hash)), { ok: true, data: { mode: "turn" } });
    assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)()), "the message started a turn");
});

// --- what stays refused ---

test("control: a finished run whose tab closed, its row not saying noTab, refuses a bare send and takes one after the resume", T, async () => {
    const r = await ran({ start: "tab", task: false });
    await r.closeTab();
    const w = await r.evict();
    const row = w.rows().get(r.hash);
    assert.equal(row.background, undefined, JSON.stringify(row));
    const bare = await w.command({ type: "session.send", session: sessionOf(r.hash), text: "hello" });
    assert.deepEqual(bare, { ok: false, error: { code: "unavailable", message: CLOSED } });
    assert.equal(w.turns().length, 0);
    assert.ok((await sendAsClient(w, r.hash, row, "hello")).ok);
});

test("control: a deleted session with a waiting result takes no message", T, async () => {
    const r = await ran();
    const w = await r.evict();
    assert.ok((await w.command({ type: "session.delete", session: sessionOf(r.hash) })).ok);
    const sent = await w.command({ type: "session.send", session: sessionOf(r.hash), text: "hello" });
    assert.equal(sent.error?.code, "not-found", JSON.stringify(sent));
    assert.equal(w.turns().length, 0);
});

test("control: an archived session (no live row) takes no message and is not brought back by one", T, async () => {
    const { IDBFactory } = require("fake-indexeddb");
    const ops = [];
    const w = loadBackground({ config: { sessionArchive: true }, indexedDB: new IDBFactory(), onArchiveOp: async (msg) => { ops.push(msg.op); return { ok: true, result: msg.op === "list" ? [] : null }; } });
    const port = w.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    port.send({ type: "cmd", id: 1, command: { type: "session.send", session: sessionOf("arch0001"), text: "hello" } });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type === "result")));
    assert.equal(port.messages.find((m) => m.id === 1 && m.type === "result").result.error?.code, "not-found");
    assert.ok(!ops.includes("read"), "nothing was unarchived");
});

test("a run on a tab privacy mode covers takes no message, and takes it once the mode is off", T, async () => {
    const r = await ran({ start: "tab", task: false });
    const say = async () => structuredClone(await r.w.command({ type: "session.send", session: sessionOf(r.hash), text: "hello" }));
    const before = r.w.turns().length;
    r.w.bg.setLocal({ privacyMode: { all: true, tabs: [] } });
    const refused = await say();
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "forbidden", JSON.stringify(refused));
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(r.w.turns().length, before, "no turn ran");
    r.w.bg.setLocal({ privacyMode: { all: false, tabs: [] } });
    assert.deepEqual(await say(), { ok: true, data: { mode: "turn" } }, "the same run, uncovered");
    assert.ok(await until(() => r.w.turns().length > before && r.w.idle(r.hash)()));
});

test("a run at its step limit on a tab privacy mode covers is not continued, and is once the mode is off", T, async () => {
    const r = await ran({ start: "tab", capped: true, task: false });
    const go = async () => structuredClone(await r.w.command({ type: "session.continue", session: sessionOf(r.hash) }));
    const before = r.w.turns().length;
    r.w.bg.setLocal({ privacyMode: { all: true, tabs: [] } });
    const refused = await go();
    assert.equal(refused.ok, false, JSON.stringify(refused));
    assert.equal(refused.error.code, "forbidden", JSON.stringify(refused));
    await new Promise((res) => setTimeout(res, 200));
    assert.equal(r.w.turns().length, before, "no turn ran");
    r.w.bg.setLocal({ privacyMode: { all: false, tabs: [] } });
    assert.deepEqual(await go(), { ok: true, data: {} }, "the same run, uncovered");
    assert.ok(await until(() => r.w.turns().length > before && r.w.idle(r.hash)()));
});

const PRIVACY_REFUSAL = "Privacy mode is on: the person has paused your access to this. Do not retry it or reach it another way. Continue without it, or finish and say what you could not do.";
const NEWS = "https://news.example/today";

test("a run with no tab whose last page privacy mode covers takes a message before and after an eviction, is told of no page, and cannot navigate", T, async () => {
    const r = await ran({ start: "tab" });
    await r.closeTab();
    r.w.bg.setLocal({
        privacyMode: { all: true, tabs: [] },
        // The navigate needs no card, so its answer is privacy mode's own.
        ml_policies_global: [{ id: "allow-news", scope: "global", consumer: "fetch", effect: "allow", source: `(c) => c.host === "news.example"`, label: "allow news", origin: "person", created: 1760000000000 }],
    });
    const first = r.w.turns().length;
    assert.deepEqual(await r.w.command({ type: "session.send", session: sessionOf(r.hash), text: "still there?" }), { ok: true, data: { mode: "turn" } }, "before the eviction");
    assert.ok(await until(() => r.w.turns().length > first && r.w.idle(r.hash)()));
    // Another result waits, so the new worker's row says noTab again.
    r.w.bg.context.__mlDetachTaskForTest(r.hash, "python_exec").finish({ text: "ANOTHER-RESULT" });
    assert.ok(await until(() => r.w.rows().get(r.hash)?.background?.waiting === 1), JSON.stringify(r.w.rows().get(r.hash)));
    const w = await r.evict();
    assert.deepEqual(await sendAsClient(w, r.hash, w.rows().get(r.hash)), { ok: true, data: { mode: "turn" } });
    assert.ok(await until(() => w.turns().length === 1 && w.idle(r.hash)()));
    const sentText = JSON.stringify(w.turns()[0].body.messages);
    const note = /\[this session was resumed with no tab[^\]]*\]/.exec(sentText)?.[0];
    assert.ok(note, sentText);
    assert.ok(!note.includes("site.example"), "the note names no page");
    const turns = w.turns().length;
    w.script.push({ name: "navigate", args: { url: NEWS } });
    assert.deepEqual(await w.command({ type: "session.send", session: sessionOf(r.hash), text: "open the news" }), { ok: true, data: { mode: "turn" } });
    assert.ok(await until(() => w.turns().length === turns + 2 && w.idle(r.hash)()), "the navigate was answered and the turn ended");
    const read = w.turns().at(-1).body.messages.filter((m) => m.role === "tool").at(-1);
    assert.equal(String(read?.content), PRIVACY_REFUSAL);
    assert.equal(w.bg.tabsCreated.length, 0, "no tab was opened");
    assert.equal(w.rows().get(r.hash).background?.noTab, true, "the run still has no tab");
});
