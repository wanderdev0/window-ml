// redteam-move-destination.test.mjs — a move or a resume of a run must not hand the destination page names it does not
// need, and must not reach a document that was not the one the worker read at the move.
//
// Two rules, one row each where they can be told apart:
//   A. A move or a resume of a run sends the destination page no model name and no tool name outside the extension's
//      builtin tools, whoever built the run (a page-built run included). The shell's own debug event
//      (ML_DEBUG_TO_PAGE) is not a page carrier: it is never re-posted on the page's window and its name goes nowhere
//      outside our closed root (the last row measures it); every other message to the tab, and every injected or
//      user script, is scanned.
//   B. A document that was not the one the worker read at the move (the tab navigated, redirected or reloaded in
//      between) gets no message of ours and no script of ours, also when a content script of the new document announces
//      itself in that window.
//
// A's name check reads every message sent to the destination tab, so it fires on any message shape (the replay the
// destination draws from included). B's swap happens between the worker's first read of the destination tab and the
// adopt: the mock's chrome.tabs.get answers with the tab as it was, then the tab commits a new document and that
// document's content script sends CONTENT_READY before the worker's next step.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";
import fs from "node:fs";
import { IDBFactory } from "fake-indexeddb";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, FakeMessageChannel, FakeMessageEvent, runIdOf } = require("./helpers");
const { JSDOM } = require("jsdom");

const T = { timeout: 30000 };
const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const NEXT_URL = "https://other.example/next";
const HOME = 7;
const ELSEWHERE = 8;
const MODEL = "MODEL-NAME-MARK-42";
const PAGE_TOOL = "PAGE_TOOL_MARK_91";
const CHAT_PAGE = { url: "chrome-extension://test/chat.html" };
const tick = () => new Promise((r) => setTimeout(r, 0));
async function until(done, cap = 6000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
const silence = (ms) => new Promise((r) => setTimeout(r, ms));
const plain = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));
const hudOn = (tabId, url) => ({ tab: { id: tabId, url }, url: "chrome-extension://test/sidebar.html", frameId: 1 });
const pageOn = (tabId, url, documentId) => ({ tab: { id: tabId, url }, url, origin: new URL(url).origin, frameId: 0, ...(documentId ? { documentId } : {}) });

/** A worker-built run on HOME, its first turn settled. `keep` keeps the session so a resume has a history to read. */
async function workerWorld({ keep = false, indexedDB, approvals = null, script = () => null } = {}) {
    let n = 0, bg;
    const answer = (ev, tabId) => bg.send({ type: "SET_APPROVAL", payload: { runId: ev.id, seq: ev.seq, decision: true } }, pageOn(tabId, tabId === ELSEWHERE ? OTHER_URL : SITE_URL));
    bg = loadBackground({
        ...(indexedDB ? { indexedDB } : {}),
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test-0123456789abcdef", model: MODEL, apiFormat: "openai", debugMode: "off" },
        local: { ml_site_always: ["https://site.example", "https://other.example"] },
        openTabs: [{ id: HOME, windowId: 3, active: true, url: SITE_URL, title: "Site" }, { id: ELSEWHERE, windowId: 3, active: false, url: OTHER_URL, title: "Other" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: MODEL }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            if (!(Array.isArray(call.body?.tools) && call.body.tools.length)) return jsonResponse({ choices: [{ message: { content: "" } }] });
            const step = script();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: [{ id: `c${n++}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } }] } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { needInject: true, pageInfo: "" };
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval && approvals) approvals.push({ tab: t, event: msg.event });
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            const p = msg.payload ?? {};
            if (p.finish || p.renderOnly || p.precheck || p.readonlyTry) return {};
            return { result: "ran" };
        },
    });
    bg.commit?.(HOME, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(ELSEWHERE, { documentId: "doc-8", url: OTHER_URL });
    const state = () => bg.context.__mlRunStateForTest();
    const ended = (id) => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === id);
    const settled = (id) => ended(id) && !state().controllers.includes(id) && !state().starting.includes(id);
    const r = await bg.context.__mlStartUserRunForTest(HOME, { task: "probe", surface: "hud", maxSteps: 5 }, { keep });
    const hash = r.hash;
    assert.ok(await until(() => settled(hash)), "the worker run's first turn settles");
    await silence(120);
    const runLog = async () => await bg.context.__mlRunLog.all();
    const moved = async () => (await runLog()).filter((e) => e.run === hash && e.subsystem === "tab" && e.kind === "moved");
    const resume = async () => {
        const port = bg.connect("ml-sessions", CHAT_PAGE);
        port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash }, target: { kind: "tab", tabId: ELSEWHERE } } });
        assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index"), 3000), "session.resume is answered");
        return port.messages.find((m) => m.id === 1 && m.type !== "index")?.result;
    };
    const toDest = (from = 0) => bg.tabMessages.slice(from).filter(([t]) => t === ELSEWHERE).map(([, m]) => m);
    return { bg, hash, state, settled, ended, approvals, answer, runLog, moved, resume, toDest };
}

/** A page-built run on HOME (the page named its own tool and model), its first turn settled. */
async function pageWorld() {
    let bg;
    const rebuild = { toolNames: [PAGE_TOOL], model: MODEL, driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: false };
    const tools = [{ name: PAGE_TOOL, description: "find", parameters: { type: "object", properties: { text: { type: "string" } } }, requiresApproval: false, capabilities: [] }];
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "cfg-model", apiFormat: "openai", debugMode: "off" },
        local: { ml_site_always: ["https://site.example", "https://other.example"] },
        openTabs: [{ id: HOME, windowId: 3, active: true, url: SITE_URL, title: "Site" }, { id: ELSEWHERE, windowId: 3, active: false, url: OTHER_URL, title: "Other" }],
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "cfg-model" }, { id: MODEL }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (_t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { needInject: true, pageInfo: "" };
            return undefined;
        },
    });
    bg.commit?.(HOME, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(ELSEWHERE, { documentId: "doc-8", url: OTHER_URL });
    const runId = runIdOf("pagerun-names-1");
    void bg.send({ type: "START_RUN", payload: { runId, task: "x", systemPrompt: "S", tools, model: MODEL, think: null, maxSteps: 3, surface: "off", autoApproveReadonly: false, rebuild } }, pageOn(HOME, SITE_URL));
    const state = () => bg.context.__mlRunStateForTest();
    const ended = () => bg.tabMessages.some(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === runId);
    assert.ok(await until(() => ended() && !state().controllers.includes(runId) && !state().starting.includes(runId)), "the page-built run's first turn settles");
    await silence(120);
    const runLog = async () => await bg.context.__mlRunLog.all();
    const moved = async () => (await runLog()).filter((e) => e.run === runId && e.subsystem === "tab" && e.kind === "moved");
    const toDest = (from = 0) => bg.tabMessages.slice(from).filter(([t]) => t === ELSEWHERE).map(([, m]) => m);
    return { bg, runId, moved, toDest };
}

/** Every carrier that can show a name to the destination page: a message to the destination tab other than the
 *  shell's own debug event, an injected script, or a user script. A function-valued injection field is serialized as
 *  its source so a name baked into an injected function is read too. */
function nameCarriers(w, from) {
    const text = (v) => JSON.stringify(v ?? null, (_k, x) => (typeof x === "function" ? String(x) : x)) ?? "null";
    const out = [];
    for (const [tab, msg] of w.bg.tabMessages.slice(from)) {
        if (tab !== ELSEWHERE || msg?.type === "ML_DEBUG_TO_PAGE") continue;
        out.push({ what: `message ${msg?.type}`, text: text(msg) });
    }
    for (const [kind, injection] of w.bg.scriptingCalls ?? []) {
        if (kind !== "executeScript") continue;
        const target = injection?.target ?? {};
        if (target.tabId !== undefined && target.tabId !== ELSEWHERE) continue;
        out.push({ what: "executeScript", text: text(injection) });
    }
    for (const [kind, injection] of w.bg.userScriptCalls ?? []) {
        if (kind !== "execute") continue;
        const target = injection?.target ?? {};
        if (target.tabId !== undefined && target.tabId !== ELSEWHERE) continue;
        out.push({ what: "userScripts.execute", text: text(injection) });
    }
    return out;
}

/** No carrier that can reach the destination page names any of `banned`, which must be real names the run held. Every
 *  name is checked against every carrier, so a row for a second name gets its own answer. */
function assertNoName(w, from, banned, what) {
    for (const name of banned) assert.ok(name && name.length > 5, `setup: the marker ${name} is not a name`);
    const carriers = nameCarriers(w, from);
    const hits = [];
    for (const name of banned) for (const c of carriers) if (c.text.includes(name)) hits.push(`${what}: ${c.what} carries ${name}: ${c.text.slice(0, 400)}`);
    assert.deepEqual(hits, [], hits.join("\n"));
    return carriers;
}

// --- A. the destination page gets no model name and no page tool name ---

test("move destination: a settled worker-built run the person moves between turns sends the destination tab no model name", T, async () => {
    const w = await workerWorld({ keep: true });
    const before = w.bg.tabMessages.length;
    const res = plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId: w.hash } }, hudOn(ELSEWHERE, OTHER_URL)));
    assert.equal(res?.data, true, `positive control: the person's move was made: ${JSON.stringify(res)}`);
    assert.equal((await w.moved()).length, 1, "positive control: the move was recorded");
    await silence(150);
    const msgs = w.toDest(before);
    assert.ok(msgs.length > 0, "positive control: the destination tab was sent the run's replay");
    assertNoName(w, before, [MODEL], "the moved destination");
});

test("move destination: a page-built run the person moves between turns sends the destination tab no model name and no page tool name", T, async () => {
    const w = await pageWorld();
    const before = w.bg.tabMessages.length;
    const res = plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId: w.runId } }, hudOn(ELSEWHERE, OTHER_URL)));
    assert.equal(res?.data, true, `positive control: the person's move was made: ${JSON.stringify(res)}`);
    assert.equal((await w.moved()).length, 1, "positive control: the move was recorded");
    await silence(150);
    const msgs = w.toDest(before);
    assert.ok(msgs.length > 0, "positive control: the destination tab was sent the run's replay");
    assertNoName(w, before, [MODEL, PAGE_TOOL], "the moved destination");
});

test("move destination: a running turn the person moves mid-turn sends the destination tab no model name", T, async () => {
    const approvals = [];
    let live = false, stepN = 0;
    const script = () => (!live ? null : stepN++ < 2 ? { name: "exec", args: { js: "document.body.remove()" } } : null);
    const w = await workerWorld({ keep: true, approvals, script });
    // A fresh run that holds at its first gate, so the move is queued while the turn runs and applied at the step
    // boundary after the gate is answered on HOME.
    live = true;
    const r2 = await w.bg.context.__mlStartUserRunForTest(HOME, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    const hash = r2.hash;
    assert.ok(await until(() => approvals.some((a) => a.event?.id === hash)), "positive control: the fresh turn holds at its first gate on HOME");
    const before = w.bg.tabMessages.length;
    const res = plain(await w.bg.send({ type: "MOVE_RUN", payload: { runId: hash } }, hudOn(ELSEWHERE, OTHER_URL)));
    assert.match(String(res?.data?.queued ?? ""), /when its current step ends/, `positive control: the move was queued for the step boundary: ${JSON.stringify(res)}`);
    const first = approvals.find((a) => a.event?.id === hash);
    assert.equal(first.tab, HOME, "setup: the first gate is on HOME");
    void w.answer(first.event, HOME);
    // The move replays the answered first gate to the destination with its own seq; the next gate has a later seq.
    const nextGate = (a) => a.event?.id === hash && a.tab === ELSEWHERE && a.event?.seq !== first.event.seq;
    assert.ok(await until(() => approvals.some(nextGate)), "positive control: the turn's next gate is drawn on the destination");
    const second = approvals.find(nextGate);
    void w.answer(second.event, ELSEWHERE);
    assert.ok(await until(() => w.settled(hash)), "the moved turn ends");
    await silence(150);
    const msgs = w.toDest(before);
    assert.ok(msgs.length > 0, "positive control: the destination tab was sent the run's replay and its next turn");
    assertNoName(w, before, [MODEL], "the moved destination");
});

test("move destination: a saved worker-built run resumed onto another tab sends that tab no model name", T, async () => {
    const w = await workerWorld({ keep: true, indexedDB: new IDBFactory() });
    const before = w.bg.tabMessages.length;
    const res = await w.resume();
    assert.equal(res?.ok, true, `positive control: the resume was answered done: ${JSON.stringify(res)}`);
    await silence(150);
    const msgs = w.toDest(before);
    assert.ok(msgs.some((m) => m?.type === "ADOPT_RUN_NOW" && m.payload?.runId === w.hash), "positive control: the destination tab was sent the run's adopt");
    assertNoName(w, before, [MODEL], "the resumed destination");
});

// --- B. a document that was not the one the worker read at the move gets nothing of ours ---

/** Hooks the destination read the worker makes after this call: the tab commits a new document and the new document's
 *  content script announces itself while that read's answer is on its way back. */
function swapAfterRead(w, { url = NEXT_URL, documentId = "doc-8b" } = {}) {
    const chrome = w.bg.context.chrome;
    const out = { swapped: false, swapAt: -1, ready: null };
    const swap = () => {
        if (out.swapped) return;
        out.swapped = true;
        out.swapAt = w.bg.tabMessages.length;
        w.bg.commit(ELSEWHERE, { documentId, url });
        void w.bg.send({ type: "CONTENT_READY" }, pageOn(ELSEWHERE, url, documentId)).then((a) => { out.ready = plain(a); });
    };
    const origGet = chrome.tabs.get;
    chrome.tabs.get = async (id) => { const ans = await origGet(id); if (id === ELSEWHERE) swap(); return ans; };
    const wn = chrome.webNavigation;
    if (wn?.getFrame) {
        const origFrame = wn.getFrame;
        wn.getFrame = async (q) => { const ans = await origFrame(q); if (q?.tabId === ELSEWHERE && (q?.frameId ?? 0) === 0) swap(); return ans; };
    }
    return out;
}

/** Every way the destination's NEW document got something of ours: a message that is unpinned or pinned to it, or a
 *  script whose target is unpinned or names it. A send pinned to a document the tab no longer holds reaches nobody. */
function reachedNewDoc(w, from, newDocId) {
    const out = [];
    for (const args of w.bg.tabMessages.slice(from)) {
        if (args[0] !== ELSEWHERE) continue;
        const pin = args[2]?.documentId;
        if (!pin) out.push(`message ${args[1]?.type} unpinned`);
        else if (pin === newDocId) out.push(`message ${args[1]?.type} pinned ${pin}`);
    }
    for (const [kind, injection] of w.bg.scriptingCalls) {
        if (kind !== "executeScript") continue;
        const target = injection?.target ?? {};
        if (target.tabId !== ELSEWHERE) continue;
        const docs = target.documentIds;
        if (!docs) out.push(`executeScript unpinned ${JSON.stringify(injection?.files ?? injection?.func ?? "").slice(0, 80)}`);
        else if (docs.includes(newDocId)) out.push(`executeScript documentIds ${docs.join(",")}`);
    }
    for (const [kind, injection] of w.bg.userScriptCalls) {
        if (kind !== "execute") continue;
        const target = injection?.target ?? {};
        if (target.tabId !== ELSEWHERE) continue;
        const docs = target.documentIds;
        if (!docs) out.push("userScripts.execute unpinned");
        else if (docs.includes(newDocId)) out.push(`userScripts.execute documentIds ${docs.join(",")}`);
    }
    return out;
}

/** A resume of a kept run onto ELSEWHERE where the destination tab gets a new document before the adopt is made. */
async function swapResume({ url, documentId = "doc-8b" }) {
    const w = await workerWorld({ keep: true, indexedDB: new IDBFactory() });
    const hook = swapAfterRead(w, { url, documentId });
    const res = await w.resume();
    await silence(250);
    assert.equal(hook.swapped, true, "setup: the worker read the destination tab before its new document committed");
    return { w, hook, res, documentId };
}

test("move destination: the destination tab navigated before the adopt: the new document gets no message of ours and no script of ours", T, async () => {
    const { w, hook, res } = await swapResume({ url: NEXT_URL });
    const leaked = reachedNewDoc(w, hook.swapAt, "doc-8b");
    assert.deepEqual(leaked, [], `the new document got something of the run (resume answered ${JSON.stringify(res)?.slice(0, 200)})`);
    const adoptToNew = (hook.ready?.adopt ?? []).filter((a) => a?.runId === w.hash);
    assert.deepEqual(adoptToNew, [], `the new document's content script announcing itself was handed the run: ${JSON.stringify(hook.ready?.adopt?.map((a) => a?.runId))}`);
});

test("move destination: the destination tab reloaded before the adopt: the new document gets no message of ours and no script of ours", T, async () => {
    const { w, hook, res } = await swapResume({ url: OTHER_URL });
    const leaked = reachedNewDoc(w, hook.swapAt, "doc-8b");
    assert.deepEqual(leaked, [], `the new document got something of the run (resume answered ${JSON.stringify(res)?.slice(0, 200)})`);
    const adoptToNew = (hook.ready?.adopt ?? []).filter((a) => a?.runId === w.hash);
    assert.deepEqual(adoptToNew, [], `the new document's content script announcing itself was handed the run: ${JSON.stringify(hook.ready?.adopt?.map((a) => a?.runId))}`);
});

test("move destination: the new document's content script announcing itself after the destination tab was replaced is handed no run", T, async () => {
    const { w, hook } = await swapResume({ url: NEXT_URL });
    await silence(200);
    const again = plain(await w.bg.send({ type: "CONTENT_READY" }, pageOn(ELSEWHERE, NEXT_URL, "doc-8b")));
    const adoptToNew = (again?.adopt ?? []).filter((a) => a?.runId === w.hash);
    assert.deepEqual(adoptToNew, [], `a fresh announce from the new document was handed the run: ${JSON.stringify(again?.adopt?.map((a) => a?.runId))}`);
    assert.deepEqual(reachedNewDoc(w, hook.swapAt, "doc-8b"), [], "the new document got a message or a script of the run");
});

test("move destination: control: when the destination tab keeps its document, the same resume adopts the run there", T, async () => {
    const w = await workerWorld({ keep: true, indexedDB: new IDBFactory() });
    const before = w.bg.tabMessages.length;
    const res = await w.resume();
    await silence(200);
    assert.equal(res?.ok, true, `the resume was answered done: ${JSON.stringify(res)}`);
    const adopts = w.bg.tabMessages.slice(before).filter(([t, m]) => t === ELSEWHERE && m?.type === "ADOPT_RUN_NOW" && m.payload?.runId === w.hash);
    assert.ok(adopts.length >= 1, "the destination tab was sent the run's adopt");
    const ready = plain(await w.bg.send({ type: "CONTENT_READY" }, pageOn(ELSEWHERE, OTHER_URL, "doc-8")));
    assert.ok((ready?.adopt ?? []).some((a) => a?.runId === w.hash), `the destination's own content script was handed the run: ${JSON.stringify(ready?.adopt?.map((a) => a?.runId))}`);
});

// --- Rule A, the carrier it allows: the shell's own debug event ---

/**
 * The BUILT content.js and sidebar-shell.js in one jsdom window on a visible allowed page, with the shell's overlay
 * mounted (its closed shadow root), a page port handed over as injected.js does, and the runtime listeners captured so a
 * test can deliver a worker message. Records every way a value could leave content.ts or the shell for the page:
 * posts on the page's window, messages on the page's port, the light DOM, web storage, cookie, name and history, and
 * what the background is sent.
 */
async function shellPage() {
    const dom = new JSDOM("<!doctype html><html><head></head><body><p>a page</p></body></html>", { url: "https://allowed.example/", runScripts: "outside-only", pretendToBeVisual: true });
    const w = dom.window, listeners = [], portListeners = [];
    const sent = [], stored = [], pageWindowPosts = [], pagePortPosts = [];
    w.addEventListener("message", (e) => pageWindowPosts.push(e.data));
    w.chrome = {
        runtime: {
            id: "test", getURL: (p) => `chrome-extension://test/${p}`, lastError: undefined,
            sendMessage: (m, cb) => {
                sent.push(m);
                const answer = m?.type === "CONTENT_READY" ? { open: true, adopt: [] } : undefined;
                if (cb) queueMicrotask(() => cb(answer));
                return Promise.resolve(answer);
            },
            onMessage: { addListener: (f) => listeners.push(f) },
            connect: () => ({ onMessage: { addListener() {} }, onDisconnect: { addListener() {} }, postMessage() {}, disconnect() {} }),
        },
        storage: {
            sync: { get: (d, cb) => { const r = { ...d, debugMode: "overlay" }; if (cb) cb(r); return Promise.resolve(r); }, set: (v) => { stored.push(v); return Promise.resolve(); } },
            local: { get: (d, cb) => { if (cb) cb(d || {}); return Promise.resolve(d || {}); }, set: (v) => { stored.push(v); return Promise.resolve(); } },
            onChanged: { addListener() {} },
        },
        dom: { openOrClosedShadowRoot: () => null },
    };
    w.MessageChannel = FakeMessageChannel;
    w.MessageEvent = FakeMessageEvent;
    if (!w.matchMedia) w.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    const add = w.addEventListener.bind(w);
    w.addEventListener = (t, f, o) => { if (t === "ml-page-port") portListeners.push(f); else add(t, f, o); };
    w.eval(fs.readFileSync(new URL("../dist/content.js", import.meta.url), "utf8"));
    w.eval(fs.readFileSync(new URL("../dist/sidebar-shell.js", import.meta.url), "utf8"));
    await silence(40);
    /** Deliver `msg` to the content script's and shell's runtime listeners as the worker. */
    const deliver = (msg) => new Promise((resolve) => {
        let async = false;
        for (const f of listeners) if (f(msg, { id: "test" }, resolve) === true) async = true;
        if (!async) setTimeout(() => resolve(undefined), 30);
    });
    /** Hand the content script a page port, as injected.js does, and record what content.ts sends to the page. */
    const handOver = () => {
        const ch = new FakeMessageChannel();
        ch.port1.onmessage = (e) => pagePortPosts.push(e.data);
        for (const f of portListeners) f(new FakeMessageEvent("ml-page-port", { ports: [ch.port2] }));
        return { post: (d) => ch.port1.postMessage(d) };
    };
    /** What a page script can read outside our closed shadow roots. */
    const outsideRoot = () => {
        const out = [["light DOM", w.document.documentElement.outerHTML], ["page window posts", JSON.stringify(pageWindowPosts)], ["page port", JSON.stringify(pagePortPosts)], ["background messages", JSON.stringify(sent)], ["storage writes", JSON.stringify(stored)], ["document.cookie", w.document.cookie], ["window.name", w.name], ["history.state", JSON.stringify(w.history?.state ?? null)]];
        for (const [store, name] of [[w.localStorage, "localStorage"], [w.sessionStorage, "sessionStorage"]]) {
            for (let i = 0; i < store.length; i++) { const k = store.key(i); out.push([`${name}[${k}]`, `${k}=${store.getItem(k)}`]); }
        }
        return out;
    };
    return { w, deliver, handOver, outsideRoot, pagePortPosts, pageWindowPosts, close: () => w.close() };
}

test("move destination: a debug event carrying a marked model name is posted on no page window and written nowhere outside the extension's closed root", T, async () => {
    const MARK = "MODEL-NAME-MARK-77";
    const s = await shellPage();
    assert.ok(s.w.document.getElementById("ml-sb-root"), "setup: the shell's overlay is mounted");
    s.handOver();
    await silence(20);
    // Positive controls: the harness hears a message posted on the page's window, and content.ts handing the page a
    // message it is meant to see.
    s.w.postMessage({ type: "PROBE_WINDOW_77" }, "*");
    await s.deliver({ type: "SERVER_TOOL_STREAM", requestId: "r-1", frame: { type: "chunk" }, at: 1 });
    await silence(20);
    assert.ok(s.pageWindowPosts.some((d) => d?.type === "PROBE_WINDOW_77"), "positive control: a page window post was not recorded");
    assert.ok(s.pagePortPosts.some((d) => d?.type === "SERVER_TOOL_STREAM"), `positive control: content.ts did not send the page a message it relays: ${JSON.stringify(s.pagePortPosts).slice(0, 300)}`);
    const ev = { kind: "agent", id: "run-debug-77", ts: 1, save: true, session: { hash: "run-debug-77", turn: 0 }, task: "t", model: MARK, maxSteps: 1, config: null };
    assert.ok(JSON.stringify(ev).includes(MARK), "setup: the event carries the mark");
    await s.deliver({ type: "ML_DEBUG_TO_PAGE", event: ev });
    await silence(40);
    const leaked = s.outsideRoot().filter(([, text]) => String(text).includes(MARK)).map(([where, text]) => `${where}: ${String(text).slice(0, 300)}`);
    assert.deepEqual(leaked, [], `the debug event's mark reached the page: ${leaked.join(" | ")}`);
    s.close();
});
