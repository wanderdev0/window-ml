// send-during-move-world.mjs — the worker under test for a person's message and a move of its run: the run, the senders, and what a row reads.
//
// Shared by send-during-move.test.mjs and send-during-move-gates.test.mjs: each row is a run in the real bundle
// (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`).

import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import "./stub-css.mjs";

const require = createRequire(import.meta.url);
const { runIdOf } = require("./helpers");
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

export const T = { timeout: 120000 };
export const SITE_URL = "https://site.example/page";
export const OTHER_URL = "https://other.example/doc";
export const HUD_URL = "chrome-extension://test/sidebar.html";
export const CHAT = { url: "chrome-extension://test/sidebar/chat.html" };
/** move-run.ts RUNNING: what a move of a run whose turn is starting is told. */
export const STARTING = "That session is starting: wait for its turn to begin or end, then move it.";

/** What the chat page's send is told when its run changed tabs under it. */
export const CHANGED_TABS = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";

/** The note on the tab a run stays on when a held-back move is dropped. */
export const NOT_MOVED = "This session was not moved: messages were still being sent to it. Move it again.";

export const TEXT = "racing text";
export const RESULT = "THE-CELL-RESULT";
export const PDF = { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7 annual").toString("base64") };
export const PDF_DOC = { pageCount: 1, pages: [{ n: 1, text: "Annual report", kind: "text", measure: {} }] };
export const UNREADABLE = { ok: false, code: "encrypted", refusal: "This PDF is encrypted." };
export const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
export const tick = () => new Promise((r) => setTimeout(r, 0));
export const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };
export const micro = async (k) => { for (let i = 0; i < k; i++) await null; };
/** Waits until `done()` holds, for at most `cap` macrotasks. */
export async function until(done, cap = 3000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

/** A promise and the call that settles it: what a test holds an answer on. */
export const held = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; };

export const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);
export const hudOn = (tabId) => ({ tab: { id: tabId, url: { 8: OTHER_URL, 10: "https://third.example/page" }[tabId] ?? SITE_URL }, url: HUD_URL, frameId: 1 });
export const pageOn = (tabId) => ({ tab: { id: tabId, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 });
export const sessionOf = (hash) => ({ runtime: "local", hash });
/**
 * One worker with tab 7 (the run's) and tab 8 open, its chat page's port, and what a row reads of it. `hooks.onPdf(msg)`
 * answers the PDF reader, `hooks.onRead(call)` a model request that offers no tools (an image being read) before its answer, `hooks.onPageTool(msg)` a delegated tool call, `hooks.onAdopt(tab, msg)` an adopt before its answer, which it may give in place of the page's context, `hooks.onToPage(msg, tab)` the relay to a
 * page-built run's page; `script` holds the tool calls the model makes, one entry a request (an array makes several in one step), else it answers "done".
 */
export function world(over = {}) {
    const script = [], hooks = {};
    const tabs = over.openTabs ?? [
        { id: 7, windowId: 3, active: false, url: SITE_URL, title: "Site" },
        { id: 8, windowId: 3, active: true, url: OTHER_URL, title: "Other" },
        { id: 10, windowId: 3, active: false, url: "https://third.example/page", title: "Third" },
    ];
    const bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off", taskNotifyOnly: true, ...over.config },
        indexedDB: over.idb ?? new IDBFactory(), openTabs: tabs, alarms: true, openCreated: true,
        onTabsGet: (id, answer) => hooks.onTabsGet?.(id, answer),
        ...(over.local ? { local: over.local } : {}), ...(over.session ? { session: over.session } : {}),
        onPdfRead: (msg) => (hooks.onPdf ? hooks.onPdf(msg) : { ok: true, doc: PDF_DOC }),
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = call.body?.tools?.length ? script.shift() : null;
            if (call.body?.tools?.length) await hooks.onModel?.();
            else await hooks.onRead?.(call);
            const calls = step && [step].flat().map((s) => ({ id: `c${Math.random()}`, type: "function", function: { name: s.name, arguments: JSON.stringify(s.args) } }));
            return jsonResponse({ choices: [{ message: step ? { content: null, tool_calls: calls } : { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return (await hooks.onAdopt?.(t, msg)) ?? { pageInfo: "" };
            if (msg.type === "ML_SESSION_TO_PAGE") return hooks.onToPage?.(msg, t);
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            return hooks.onPageTool ? hooks.onPageTool(msg) : { result: "ran" };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const port = bg.connect("ml-sessions", CHAT);
    port.send({ type: "sessions" });
    let id = 100;
    const command = async (c) => {
        const n = ++id;
        port.send({ type: "cmd", id: n, command: c });
        const answer = () => port.messages.find((m) => m.type === "result" && m.id === n);
        assert.ok(await until(answer), `the command is answered: ${c.type}`);
        return answer().result;
    };
    const row = (hash) => {
        let r = null;
        for (const m of port.messages) {
            if (m.type !== "index") continue;
            if (m.update.type === "snapshot") r = m.update.sessions.find((x) => x.id.hash === hash) ?? r;
            else if (m.update.type === "upsert" && m.update.session.id.hash === hash) r = structuredClone(m.update.session);
        }
        return r;
    };
    /** The model's turns: requests that offer tools (a title or a vision read offers none). */
    const turns = () => bg.calls.filter((c) => c.url.includes("/chat/completions") && c.body?.tools?.length).map((c) => c.body);
    const state = () => bg.context.__mlRunStateForTest();
    const idle = (hash) => () => !state().controllers.includes(hash) && !state().starting.includes(hash);
    /** The run's events as the worker sent them to a tab, with the tab each went to. */
    const events = (hash) => bg.tabMessages.filter(([, m]) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.session?.hash === hash).map(([tab, m]) => ({ tab, event: m.event }));
    return { bg, tabs, port, script, hooks, command, row, turns, state, idle, events };
}

/** The first turn of a worker-built run on tab 7, settled. */
export async function settled(over) {
    const w = world(over);
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.row(hash)?.status === "done"), "the first turn settles");
    return { w, hash };
}

export const move = (w, hash, tab = 8) => w.bg.send({ type: "MOVE_RUN", payload: { runId: hash } }, hudOn(tab));
/** A send's answer as one of sent, refused (with a sentence) or neither. */
export const fromCommand = (r) => (r.ok ? { sent: true, said: r.data.mode } : { sent: false, said: r.error.message });

export const chatSend = async (w, hash, text = TEXT, more = {}) => fromCommand(await w.command({ type: "session.send", session: sessionOf(hash), text, ...more }));
export const hudSend = async (w, hash, text = TEXT, more = {}) => {
    const r = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text, surface: "hud", ...more } }, hudOn(7));
    if (r.data === "turn" || r.data === "steer") return { sent: true, said: r.data };
    return r.refused ? { sent: false, said: r.refused } : { sent: false, neither: true, said: JSON.stringify(r) };
};

export const userCount = (body, text) => (body?.messages ?? []).filter((m) => m.role === "user" && JSON.stringify(m.content).includes(text)).length;
export const NOT_SENT = /Your message was not sent: /;
/** The `agent-say` events that carry `text`, and whether the not-sent line follows the first of them. */
export function shownAs(w, hash, text) {
    const all = w.events(hash);
    const at = all.findIndex((e) => e.event.kind === "agent-say" && String(e.event.text).includes(text));
    const lined = at >= 0 && all.slice(at + 1).some((e) => e.event.kind === "agent-note" && NOT_SENT.test(e.event.text));
    return { says: all.filter((e) => e.event.kind === "agent-say" && String(e.event.text).includes(text)), lined };
}

/**
 * What broke the rule in one race, as sentences; empty when it held. Runs the next turn from the chat page to read the
 * history it is sent.
 * @param w the worker
 * @param hash the run
 * @param o the send's answer, the turns made before the race, and the move's answer when it raced
 */
export async function judge(w, hash, { send, before, moved, text = TEXT }) {
    const bad = [];
    await until(w.idle(hash));
    await ticks(150);
    const during = w.turns().slice(before).filter((b) => userCount(b, text));
    const shown = shownAs(w, hash, text);
    if (send.neither) bad.push(`answered neither sent nor refused: ${send.said}`);
    else if (send.sent) {
        if (during.length !== 1) bad.push(`answered sent ("${send.said}"), and ${during.length} model requests carry it`);
    } else {
        if (!send.said) bad.push("refused with no reason");
        if (during.length) bad.push(`refused ("${send.said}"), and ${during.length} model requests carry it`);
        if (shown.says.length && !shown.lined) bad.push(`refused ("${send.said}"), and an agent-say shows it with no not-sent line`);
    }
    if (moved?.data === true && send.sent && shown.says.some((e) => e.tab === 7)) bad.push("moved at once, and the message was also delivered on the tab it left");
    const at = w.turns().length;
    const next = await chatSend(w, hash, "follow up");
    if (!next.sent) bad.push(`the next message is refused: ${next.said}`);
    else {
        await until(() => w.turns().length > at && w.idle(hash)());
        const last = w.turns()[at];
        const have = userCount(last, text);
        if (have !== (send.sent ? 1 : 0)) bad.push(`answered ${send.sent ? "sent" : "refused"}, and the next turn's history has it ${have} times`);
    }
    return bad;
}

export const findByText = { name: "findByText", description: "find", parameters: { type: "object", properties: { text: { type: "string" } } }, requiresApproval: false, capabilities: [] };
export const rebuild = { toolNames: ["findByText"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
export const pagePayload = (runId, more) => ({ runId, task: TEXT, systemPrompt: "S", tools: [findByText], model: "m", think: null, maxSteps: 3,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...more });

/** A run page 7 built, its first turn settled. */
export async function pageBuilt() {
    const w = world();
    const hash = runIdOf("pagebuilt1");
    const r = await w.bg.send({ type: "START_RUN", payload: pagePayload(hash, { task: "first", rebuild }) }, pageOn(7));
    assert.ok(!r.error, JSON.stringify(r));
    assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.state().bgRuns.includes(hash)), "the first turn settles");
    return { w, hash };
}

export const HISTORY = [{ role: "system", content: "S" }, { role: "user", content: "first" }, { role: "assistant", content: "done" }];
/** The page's own next turn: a handle's `run` (START_RUN with its history) or a resume (RESUME_RUN). */
export const pageTurn = async (w, hash, type) => {
    const payload = type === "START_RUN" ? pagePayload(hash, { rebuild, resumeMessages: structuredClone(HISTORY) }) : { runId: hash, task: TEXT };
    const r = await w.bg.send({ type, payload }, pageOn(7));
    return r.error ? { sent: false, said: r.error } : r.data?.cancelled ? { sent: false, said: r.data.summary } : { sent: true, said: "turn" };
};

/** Holds the model's next answer: `asked()` once it is being asked, `release()` lets it answer. */
export function holdModel(w) {
    const gate = held();
    let asked = false;
    w.hooks.onModel = async () => { if (asked) return; asked = true; await gate.promise; };
    return { asked: () => asked, release: gate.release };
}

/**
 * A settled run with a second turn waiting on its last model answer, and a move to tab 8 queued for it: there is no step
 * boundary left, so the move is made after the turn.
 */
export async function queuedOnLiveTurn(over) {
    const { w, hash } = await settled(over);
    const model = holdModel(w);
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(model.asked), "the turn is asking the model");
    const moved = await move(w, hash);
    assert.ok(moved.data?.queued, `queued: ${JSON.stringify(moved)}`);
    return { w, hash, release: model.release };
}

/**
 * A move to tab 8 queued on a live turn, then a message in the PDF reader while that turn ends: the move is held back.
 * @param send the sender
 * @param over the world's options
 */
export async function queuedUnderSend(send, over) {
    const q = await queuedOnLiveTurn(over);
    const { w, hash } = q;
    const r = reader(w);
    const sending = send(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0), "the send is in the PDF reader");
    q.release();
    assert.ok(await until(() => w.idle(hash)()), "the live turn ends");
    await ticks(100);
    assert.deepEqual({ queued: await queuedTab(w, hash), tab: w.row(hash).page?.tabId }, { queued: 8, tab: 7 }, "the move waits for the message");
    return { w, hash, r, sending };
}

/** The tab a queued move of the run names, as the state inspector reads it; undefined when none is queued. */
export const queuedTab = async (w, hash) => (await w.bg.send({ type: "DUMP_RUN_STATE", payload: { run: hash } }, hudOn(7))).data.entries.find((e) => e.id === "run.queuedMove")?.value ?? undefined;

export const notes = (w, hash) => w.events(hash).filter((e) => e.event.kind === "agent-note").map((e) => ({ tab: e.tab, text: e.event.text }));
export const dropped = async (w, hash) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "move-dropped")
    .map((e) => ({ subsystem: e.subsystem, kind: e.kind, reason: e.reason }));

export const movedNotes = (body) => (body?.messages ?? []).filter((m) => m.role === "system" && /moved this run/.test(String(m.content))).length;
/** A tool call that only makes a step boundary. */
export const STEP = { name: "nothing_by_this_name", args: {} };

/** The PDF reader held: `asked()` how many reads wait, `answer(reply)` releases the oldest. */
export function reader(w) {
    const waiting = [];
    let asked = 0;
    w.hooks.onPdf = () => { asked++; const h = held(); waiting.push(h); return h.promise; };
    return { asked: () => asked, answer: (reply = { ok: true, doc: PDF_DOC }) => waiting.shift().release(reply) };
}

/** Holds the first read of tab `tab` made while the run has no turn: the read of a queued move being made. */
export function holdMove(w, hash, tab) {
    const gate = held();
    let holding = false, armed = true;
    w.hooks.onTabsGet = async (id) => {
        if (!armed || id !== tab || w.state().controllers.includes(hash)) return;
        armed = false; holding = true;
        await gate.promise;
    };
    return { holding: () => holding, release: gate.release };
}

/** The send's answer, and the turn it started (if any) ended. */
export async function answered(w, hash, sending) {
    const answer = await sending;
    await until(w.idle(hash));
    await ticks(200);
    return answer;
}

let ui;   // the reducer and exporters, loaded once
/** The sidebar's reducer and both exporters, over a DOM. */
async function exporters() {
    if (ui) return ui;
    const dom = new JSDOM("<body></body>", { pretendToBeVisual: true });
    const { window } = dom;
    Object.assign(globalThis, { window, document: window.document, getComputedStyle: window.getComputedStyle, HTMLElement: window.HTMLElement, Node: window.Node, Event: window.Event });
    const { onDebug } = await import("../src/sidebar/debug-reducer.ts");
    const { sessionMap } = await import("../src/sidebar/store.ts");
    const { serializeSession } = await import("../src/sidebar/export/export.ts");
    const { sessionToJson } = await import("../src/sidebar/export/export-json.ts");
    return (ui = { onDebug, sessionMap, serializeSession, sessionToJson });
}

/** What each export holds of a run, from the events the worker sent (a move's replay of them counted once). */
export async function exported(w, hash) {
    const { onDebug, sessionMap, serializeSession, sessionToJson } = await exporters();
    sessionMap.clear();
    const seen = new Set();
    for (const { event } of w.events(hash)) {
        const key = JSON.stringify(event);
        if (!seen.has(key)) { seen.add(key); onDebug(structuredClone(event)); }
    }
    const s = sessionMap.get(hash);
    assert.ok(s, "the reducer built the session");
    return { md: serializeSession(s).md, json: sessionToJson(s).session };
}
