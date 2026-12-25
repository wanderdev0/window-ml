// send-during-move.test.mjs — a person's message sent while its run is moved to another tab (docs/spec/MOVE_RUN.md).
//
// Each row is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`). A race is
// played by starting one side N microtask steps after the other. The rule of every race (`judge`): a send answered as
// sent has its text in exactly one model request and in the next turn's history; a send answered as refused has it in
// none, now or later, and no `agent-say` shows it as delivered without the line that says it was not sent; and a run
// moved at once did not also take the message on the tab it left.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { JSDOM } from "jsdom";
import vm from "node:vm";
import "./stub-css.mjs";
import { RUN_DETACHED, RUN_MOVED } from "../src/sw/page-route.ts";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");
const { IDBFactory } = require("fake-indexeddb");

const T = { timeout: 120000 };
const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/doc";
const HUD_URL = "chrome-extension://test/sidebar.html";
const CHAT = { url: "chrome-extension://test/sidebar/chat.html" };
/** move-run.ts RUNNING: what a move of a run whose turn is starting is told. */
const STARTING = "That session is starting: wait for its turn to begin or end, then move it.";
/** What the chat page's send is told when its run changed tabs under it. */
const CHANGED_TABS = "This session changed tabs while your message was being sent, so the message was not sent. Send it again.";
/** The note on the tab a run stays on when a held-back move is dropped. */
const NOT_MOVED = "This session was not moved: messages were still being sent to it. Move it again.";
const TEXT = "racing text";
const RESULT = "THE-CELL-RESULT";
const PDF = { name: "report.pdf", type: "application/pdf", data: Buffer.from("%PDF-1.7 annual").toString("base64") };
const PDF_DOC = { pageCount: 1, pages: [{ n: 1, text: "Annual report", kind: "text", measure: {} }] };
const UNREADABLE = { ok: false, code: "encrypted", refusal: "This PDF is encrypted." };
const PIXEL = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";

const tick = () => new Promise((r) => setTimeout(r, 0));
const ticks = async (n) => { for (let i = 0; i < n; i++) await tick(); };
const micro = async (k) => { for (let i = 0; i < k; i++) await null; };
/** Waits until `done()` holds, for at most `cap` macrotasks. */
async function until(done, cap = 3000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }
/** A promise and the call that settles it: what a test holds an answer on. */
const held = () => { let release; const promise = new Promise((r) => { release = r; }); return { promise, release }; };
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

const hudOn = (tabId) => ({ tab: { id: tabId, url: { 8: OTHER_URL, 10: "https://third.example/page" }[tabId] ?? SITE_URL }, url: HUD_URL, frameId: 1 });
const pageOn = (tabId) => ({ tab: { id: tabId, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 });
const sessionOf = (hash) => ({ runtime: "local", hash });

// --- the worker under test ---

/**
 * One worker with tab 7 (the run's) and tab 8 open, its chat page's port, and what a row reads of it. `hooks.onPdf(msg)`
 * answers the PDF reader, `hooks.onPageTool(msg)` a delegated tool call, `hooks.onToPage(msg, tab)` the relay to a
 * page-built run's page; `script` holds the tool calls the model makes, one a request, else it answers "done".
 */
function world(over = {}) {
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
            const toolCall = step && { id: `c${Math.random()}`, type: "function", function: { name: step.name, arguments: JSON.stringify(step.args) } };
            return jsonResponse({ choices: [{ message: step ? { content: null, tool_calls: [toolCall] } : { content: "done" } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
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
async function settled(over) {
    const w = world(over);
    const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 5 }, { keep: true });
    assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.row(hash)?.status === "done"), "the first turn settles");
    return { w, hash };
}

/** A settled run whose tab 7 then closed, so it is held with no tab, with one detached call's result waiting. */
async function noTab(over) {
    const { w, hash } = await settled(over);
    w.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
    assert.ok(await until(() => w.row(hash)?.background?.waiting === 1), "the result waits");
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    assert.ok(await until(() => w.row(hash)?.page?.tabId == null), "held with no tab");
    return { w, hash };
}

/** {@link noTab}, then the worker evicted: a second one over the same storage, the run in no memory of it. */
async function evicted() {
    const idb = new IDBFactory();
    const { w, hash } = await noTab({ idb });
    await new Promise((r) => setTimeout(r, 100));
    const next = world({ idb, openTabs: w.tabs, local: w.bg.localStore, session: structuredClone(w.bg.sessionStore) });
    assert.ok(await until(() => next.row(hash)), "the new worker lists the row");
    await new Promise((r) => setTimeout(r, 200));
    assert.ok(!next.state().bgRuns.includes(hash), "the run is not held");
    return { w: next, hash };
}

// --- the three senders, and the move ---

const move = (w, hash, tab = 8) => w.bg.send({ type: "MOVE_RUN", payload: { runId: hash } }, hudOn(tab));
/** A send's answer as one of sent, refused (with a sentence) or neither. */
const fromCommand = (r) => (r.ok ? { sent: true, said: r.data.mode } : { sent: false, said: r.error.message });
const chatSend = async (w, hash, text = TEXT, more = {}) => fromCommand(await w.command({ type: "session.send", session: sessionOf(hash), text, ...more }));
const hudSend = async (w, hash, text = TEXT, more = {}) => {
    const r = await w.bg.send({ type: "USER_RUN_ACTION", payload: { hash, action: "send", text, surface: "hud", ...more } }, hudOn(7));
    if (r.data === "turn" || r.data === "steer") return { sent: true, said: r.data };
    return r.refused ? { sent: false, said: r.refused } : { sent: false, neither: true, said: JSON.stringify(r) };
};

// --- the invariant ---

const userCount = (body, text) => (body?.messages ?? []).filter((m) => m.role === "user" && JSON.stringify(m.content).includes(text)).length;
const NOT_SENT = /Your message was not sent: /;
/** The `agent-say` events that carry `text`, and whether the not-sent line follows the first of them. */
function shownAs(w, hash, text) {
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
async function judge(w, hash, { send, before, moved, text = TEXT }) {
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

/** Runs `one(n)` for every step and fails once, naming every step that broke the rule. */
async function everyStep(steps, one) {
    const failures = [];
    for (const n of steps) {
        const bad = await one(n);
        if (bad.length) failures.push(`step ${n}: ${bad.join("; ")}`);
    }
    assert.deepEqual(failures, []);
}

/** MOVE_RUN, then the send `n` microtask steps later. */
async function moveThenSend(w, hash, n, send) {
    const before = w.turns().length;
    const moving = move(w, hash);
    const sending = n ? (async () => { await micro(n); return send(w, hash); })() : send(w, hash);
    const [moved, sent] = await Promise.all([moving, sending]);
    return { before, moved, send: sent };
}

// --- a send just after MOVE_RUN ---

test("a message the chat page sends just after a settled run is moved reaches the model once, or is refused", T, async () => {
    await everyStep(range(0, 12), async (n) => {
        const { w, hash } = await settled();
        return judge(w, hash, await moveThenSend(w, hash, n, chatSend));
    });
});

test("a message sent from the in-page composer just after its run is moved away reaches the model once, or is refused", T, async () => {
    await everyStep(range(0, 12), async (n) => {
        const { w, hash } = await settled();
        return judge(w, hash, await moveThenSend(w, hash, n, hudSend));
    });
});

test("a message sent just after a run held with no tab is moved is delivered or refused, and the waiting task result is not lost", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await noTab();
        const raced = await moveThenSend(w, hash, n, chatSend);
        const bad = await judge(w, hash, raced);
        const carried = w.turns().slice(raced.before).filter((b) => JSON.stringify(b.messages).includes(RESULT));
        if (!carried.length && w.row(hash)?.background?.waiting !== 1) bad.push("the task result is neither in a request nor waiting");
        if (carried.length && JSON.stringify(carried.at(-1).messages).split(RESULT).length !== 2) bad.push("the latest request does not hold the task result exactly once");
        return bad;
    });
});

test("a message sent just after an evicted run with no tab is brought to a tab is refused with a reason, or delivered", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await evicted();
        return judge(w, hash, await moveThenSend(w, hash, n, chatSend));
    });
});

// --- MOVE_RUN just after a send ---

test("a move asked for just after a message is sent is refused as starting, or made, and the message keeps the rule", T, async () => {
    await everyStep(range(1, 10), async (n) => {
        const { w, hash } = await settled();
        const before = w.turns().length;
        const sending = chatSend(w, hash);
        const moving = (async () => { await micro(n); return move(w, hash); })();
        const [send, moved] = await Promise.all([sending, moving]);
        const bad = await judge(w, hash, { send, before, moved });
        if (moved.error !== undefined && moved.error !== STARTING) bad.push(`the move is refused with: ${moved.error}`);
        return bad;
    });
});

// --- the page's own send on a run it built ---

const findByText = { name: "findByText", description: "find", parameters: { type: "object", properties: { text: { type: "string" } } }, requiresApproval: false, capabilities: [] };
const rebuild = { toolNames: ["findByText"], model: "m", driverSees: false, visionModel: null, groundingModel: null, groundingRange: 1000, pierceClosed: false, cdp: false, crossOrigin: true };
const pagePayload = (runId, more) => ({ runId, task: TEXT, systemPrompt: "S", tools: [findByText], model: "m", think: null, maxSteps: 3,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...more });
/** A run page 7 built, its first turn settled. */
async function pageBuilt() {
    const w = world();
    const hash = "pagebuilt1";
    const r = await w.bg.send({ type: "START_RUN", payload: pagePayload(hash, { task: "first", rebuild }) }, pageOn(7));
    assert.ok(!r.error, JSON.stringify(r));
    assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.state().bgRuns.includes(hash)), "the first turn settles");
    return { w, hash };
}
const HISTORY = [{ role: "system", content: "S" }, { role: "user", content: "first" }, { role: "assistant", content: "done" }];
/** The page's own next turn: a handle's `run` (START_RUN with its history) or a resume (RESUME_RUN). */
const pageTurn = async (w, hash, type) => {
    const payload = type === "START_RUN" ? pagePayload(hash, { rebuild, resumeMessages: structuredClone(HISTORY) }) : { runId: hash, task: TEXT };
    const r = await w.bg.send({ type, payload }, pageOn(7));
    return r.error ? { sent: false, said: r.error } : r.data?.cancelled ? { sent: false, said: r.data.summary } : { sent: true, said: "turn" };
};

for (const type of ["START_RUN", "RESUME_RUN"]) {
    test(`a turn a page sends (${type}) on a run it built, around a move of that run, is delivered once or refused`, T, async () => {
        const failures = [];
        for (const [order, steps] of [["send after move", range(0, 10)], ["move after send", range(1, 10)]]) {
            for (const n of steps) {
                const { w, hash } = await pageBuilt();
                const before = w.turns().length;
                const after = order === "send after move";
                const first = after ? move(w, hash) : pageTurn(w, hash, type);
                const second = (async () => { await micro(n); return after ? pageTurn(w, hash, type) : move(w, hash); })();
                const [a, b] = await Promise.all([first, second]);
                const [moved, send] = after ? [a, b] : [b, a];
                const bad = await judge(w, hash, { send, before, moved });
                if (bad.length) failures.push(`${order}, step ${n}: ${bad.join("; ")}`);
            }
        }
        assert.deepEqual(failures, []);
    });
}

test("a message the chat page sends to a page-built run just after it is moved is not answered as sent and then dropped by the old page", T, async () => {
    await everyStep(range(0, 10), async (n) => {
        const { w, hash } = await pageBuilt();
        // The page's side of the relay, played: its handle answers "turn" and starts that turn (RESUME_RUN) from its tab.
        const relayed = [];
        w.hooks.onToPage = (msg, tab) => {
            relayed.push(tab);
            void w.bg.send({ type: "RESUME_RUN", payload: { runId: hash, task: msg.text } }, pageOn(tab));
            return { outcome: "turn" };
        };
        const raced = await moveThenSend(w, hash, n, chatSend);
        const bad = await judge(w, hash, raced);
        if (bad.length && relayed.length) bad.push(`(relayed to tab ${relayed})`);
        return bad;
    });
});

// --- a queued move and a message still being read ---

/** Holds the model's next answer: `asked()` once it is being asked, `release()` lets it answer. */
function holdModel(w) {
    const gate = held();
    let asked = false;
    w.hooks.onModel = async () => { if (asked) return; asked = true; await gate.promise; };
    return { asked: () => asked, release: gate.release };
}
/**
 * A settled run with a second turn waiting on its last model answer, and a move to tab 8 queued for it: there is no step
 * boundary left, so the move is made after the turn.
 */
async function queuedOnLiveTurn(over) {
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
async function queuedUnderSend(send, over) {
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

for (const [who, send] of [["the chat page", chatSend], ["the in-page composer", hudSend]]) {
    test(`a queued move held back while ${who}'s message is being read is made by the turn that message starts`, T, async () => {
        const { w, hash, r, sending } = await queuedUnderSend(send);
        const before = w.turns().length;
        r.answer();
        const answer = await answered(w, hash, sending);
        const mine = w.turns().slice(before);
        const seen = { sent: answer.sent, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId,
            dropped: await dropped(w, hash), queued: await queuedTab(w, hash) };
        assert.deepEqual(seen, { sent: true, has: [1], movedToldIn: [1], tab: 8, dropped: [], queued: undefined }, answer.said);
        assert.deepEqual(await judge(w, hash, { send: answer, before }), []);
    });
}

// --- a queued move made by another turn while the message is being read ---

for (const [who, send, sentence] of [["the chat page", chatSend, CHANGED_TABS], ["the in-page composer", hudSend, RUN_MOVED]]) {
    test(`a queued move made by a finished task's turn while ${who}'s message is being read refuses the message`, T, async () => {
        const { w, hash, r, sending } = await queuedUnderSend(send, { config: { taskNotifyOnly: false } });
        const before = w.turns().length;
        w.bg.context.__mlDetachTaskForTest(hash, "python_exec").finish({ text: RESULT });
        assert.ok(await until(() => w.turns().length > before && w.idle(hash)() && w.row(hash)?.page?.tabId === 8), "the task's turn made the move and ended");
        const taskTurn = w.turns().slice(before).map(movedNotes);
        r.answer();
        const answer = await answered(w, hash, sending);
        const seen = { taskTurn, sent: answer.sent, said: answer.said, announced: shownAs(w, hash, TEXT).says.length, requests: w.turns().filter((b) => userCount(b, TEXT)).length };
        assert.deepEqual(seen, { taskTurn: [1], sent: false, said: sentence, announced: 0, requests: 0 });
        await assertNotSent(w, hash, answer, TEXT);
        const { md, json } = await exported(w, hash);
        assert.deepEqual({ md: md.includes(TEXT), json: JSON.stringify(json.messages).includes(TEXT) }, { md: false, json: false });
    });
}

// --- a send that fails leaves the run movable ---

const movable = async (w, hash) => { const r = await move(w, hash); assert.equal(r.data, true, JSON.stringify(r)); };

for (const [what, more, onPdf] of [
    ["a file field that is not a file", { files: [{ name: "x" }] }],
    ["a PDF that will not read", { files: [PDF] }, () => UNREADABLE],
    ["a PDF reader that throws", { files: [PDF] }, () => { throw new Error("reader died"); }],
    ["images whose routing throws", { images: [PIXEL] }],
]) {
    test(`after a send refused for ${what}, the run can still be moved`, T, async () => {
        const { w, hash } = await settled();
        if (onPdf) w.hooks.onPdf = onPdf;
        const answer = await chatSend(w, hash, TEXT, more);
        assert.equal(answer.sent, false, `refused: ${answer.said}`);
        await movable(w, hash);
    });
}

test("of two sends in flight, the first refused for its file, the second is delivered exactly once", T, async () => {
    await everyStep([0, 1, 2, 4, 8, "while the first is being read"], async (n) => {
        const { w, hash } = await settled();
        const reader = held();
        let reading = false;
        w.hooks.onPdf = async () => { reading = true; await reader.promise; return UNREADABLE; };
        const before = w.turns().length;
        const first = chatSend(w, hash, "the refused one", { files: [PDF] });
        if (typeof n === "string") assert.ok(await until(() => reading));
        else await micro(n);
        const second = chatSend(w, hash);
        await ticks(50);
        reader.release();
        const [a, b] = await Promise.all([first, second]);
        const bad = [];
        if (a.sent) bad.push("the first is answered as sent");
        if (!b.sent) bad.push(`the second is refused: ${b.said}`);
        bad.push(...await judge(w, hash, { send: b, before }));
        if (w.turns().some((t) => userCount(t, "the refused one"))) bad.push("the refused one is in a request");
        return bad;
    });
});

// --- a message not sent, in the next turn and in the exports ---

let ui;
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
async function exported(w, hash) {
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

/** A message not sent: absent from the next turn's history; an export that shows its bubble shows the not-sent line too. */
async function assertNotSent(w, hash, answer, text) {
    assert.equal(answer.sent, false, `answered as ${answer.sent ? "sent" : "refused"}: ${answer.said}`);
    const at = w.turns().length;
    assert.ok((await chatSend(w, hash, "follow up")).sent);
    assert.ok(await until(() => w.turns().length > at && w.idle(hash)()));
    assert.equal(userCount(w.turns()[at], text), 0, "absent from the next turn's history");
    const { md, json } = await exported(w, hash);
    const jsonText = JSON.stringify(json.messages);
    assert.deepEqual({
        markdownShowsItWithNoLine: md.includes(text) && !NOT_SENT.test(md),
        jsonShowsItWithNoLine: jsonText.includes(text) && !NOT_SENT.test(JSON.stringify(json)),
    }, { markdownShowsItWithNoLine: false, jsonShowsItWithNoLine: false });
}

test("a message refused for its file is in neither export as a sent message, and not in the next turn's history", T, async () => {
    const { w, hash } = await settled();
    w.hooks.onPdf = () => UNREADABLE;
    const answer = await hudSend(w, hash, TEXT, { files: [PDF] });
    await assertNotSent(w, hash, answer, TEXT);
    const { md, json } = await exported(w, hash);
    assert.equal(md.includes(TEXT) || JSON.stringify(json.messages).includes(TEXT), false, "no bubble: it was refused before it was announced");
});

test("a message sent while a queued move waited is in both exports once, as sent", T, async () => {
    const { w, hash, r, sending } = await queuedUnderSend(hudSend);
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.equal(answer.sent, true, answer.said);
    const { md, json } = await exported(w, hash);
    // One bubble. It holds the text twice, as typed and as the model got it, so bubbles are counted, not occurrences.
    const bubbles = {
        md: md.split("## User Asked").slice(1).filter((part) => part.includes(TEXT)).length,
        json: json.messages.filter((m) => m.role === "user" && JSON.stringify(m).includes(TEXT)).length,
    };
    assert.deepEqual({ ...bubbles, notSent: NOT_SENT.test(md) || NOT_SENT.test(JSON.stringify(json)) }, { md: 1, json: 1, notSent: false });
});

// --- a move held back while a message is on its way ---

/** The tab a queued move of the run names, as the state inspector reads it; undefined when none is queued. */
const queuedTab = async (w, hash) => (await w.bg.send({ type: "DUMP_RUN_STATE", payload: { run: hash } }, hudOn(7))).data.entries.find((e) => e.id === "run.queuedMove")?.value ?? undefined;
const notes = (w, hash) => w.events(hash).filter((e) => e.event.kind === "agent-note").map((e) => ({ tab: e.tab, text: e.event.text }));
const dropped = async (w, hash) => (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "move-dropped")
    .map((e) => ({ subsystem: e.subsystem, kind: e.kind, reason: e.reason }));
const DROPPED_HELD = { subsystem: "tab", kind: "move-dropped", reason: "held" };
const movedNotes = (body) => (body?.messages ?? []).filter((m) => m.role === "system" && /moved this run/.test(String(m.content))).length;
/** A tool call that only makes a step boundary. */
const STEP = { name: "nothing_by_this_name", args: {} };

/** The worker's clock, stopped and moved by hand: its `Date`, its timers of a second or more, and its alarms. */
function clock(w) {
    const ctx = w.bg.context;
    vm.runInContext("(() => { const R = Date; const t0 = R.now(); globalThis.__skew = 0; globalThis.Date = class extends R {"
        + " constructor(...a) { if (a.length) super(...a); else super(t0 + globalThis.__skew); } static now() { return t0 + globalThis.__skew; } }; })()", ctx);
    const now = () => vm.runInContext("Date.now()", ctx);
    const at = (ms) => vm.runInContext(`globalThis.__skew += ${ms}`, ctx);
    const timers = new Map();
    let ids = 0;
    const real = { set: ctx.setTimeout, clear: ctx.clearTimeout };
    ctx.setTimeout = (fn, ms, ...args) => { if (!(ms >= 1000)) return real.set(fn, ms, ...args); const id = `fake${++ids}`; timers.set(id, { due: now() + ms, run: () => fn(...args) }); return id; };
    ctx.clearTimeout = (id) => { if (!timers.delete(id)) real.clear(id); };
    const due = () => [
        ...[...timers].map(([id, t]) => ({ due: t.due, fire: () => { timers.delete(id); t.run(); } })),
        ...[...w.bg.alarms.set.values()].filter((a) => a.when != null).map((a) => ({ due: a.when, fire: () => { w.bg.alarms.set.delete(a.name); w.bg.alarms.fire(a.name); } })),
    ].sort((a, b) => a.due - b.due);
    return {
        now,
        async advance(ms) {
            const end = now() + ms;
            for (let next = due()[0], i = 0; next && next.due <= end && i < 200; next = due()[0], i++) {
                if (next.due > now()) at(next.due - now());
                next.fire();
                await ticks(30);
            }
            at(end - now());
            await ticks(80);
        },
    };
}

/** The PDF reader held: `asked()` how many reads wait, `answer(reply)` releases the oldest. */
function reader(w) {
    const waiting = [];
    let asked = 0;
    w.hooks.onPdf = () => { asked++; const h = held(); waiting.push(h); return h.promise; };
    return { asked: () => asked, answer: (reply = { ok: true, doc: PDF_DOC }) => waiting.shift().release(reply) };
}
/** Holds the first read of tab `tab` made while the run has no turn: the read of a queued move being made. */
function holdMove(w, hash, tab) {
    const gate = held();
    let holding = false, armed = true;
    w.hooks.onTabsGet = async (id) => {
        if (!armed || id !== tab || w.state().controllers.includes(hash)) return;
        armed = false; holding = true;
        await gate.promise;
    };
    return { holding: () => holding, release: gate.release };
}
/** Sends the person's message with a PDF from the chat page and waits until it is in the reader. */
async function sendInReader(w, hash, r, text = TEXT) {
    const n = r.asked();
    const sending = chatSend(w, hash, text, { files: [PDF] });
    assert.ok(await until(() => r.asked() > n), "the send is in the PDF reader");
    return sending;
}
/**
 * A move to tab 8 queued on a live turn, the turn ended, and a send that took hold while that move was being made: the
 * send sits in the PDF reader, then the move's tab read is let go.
 */
async function moveHeldBack({ withClock = false } = {}) {
    const q = await queuedOnLiveTurn();
    const { w, hash } = q;
    const time = withClock ? clock(w) : undefined;
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    q.release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()), "the turn ended and its queued move is being made");
    assert.equal(w.row(hash).page?.tabId, 7, "and is not made yet");
    const n = r.asked();
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > n), "the send is in the PDF reader");
    const since = notes(w, hash).length;
    making.release();
    await ticks(100);
    return { w, hash, time, r, sending, since };
}
/** The send's answer, and the turn it started (if any) ended. */
async function answered(w, hash, sending) {
    const answer = await sending;
    await until(w.idle(hash));
    await ticks(200);
    return answer;
}

test("a move held back by a message is made at the first step boundary of the turn that message starts", T, async () => {
    const { w, hash, r, sending } = await moveHeldBack();
    w.script.push(STEP);
    const before = w.turns().length;
    r.answer();
    const answer = await answered(w, hash, sending);
    const mine = w.turns().slice(before);
    assert.deepEqual({ sent: answer.sent, requests: mine.length, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId },
        { sent: true, requests: 2, has: [1, 1], movedToldIn: [1, 1], tab: 8 }, answer.said);
});

test("a move held back by a message that is then refused is made once the send has answered", T, async () => {
    const { w, hash, r, sending } = await moveHeldBack();
    r.answer(UNREADABLE);
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, tab: w.row(hash).page?.tabId }, { sent: false, tab: 8 }, answer.said);
});

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a queued detach and a message around the turn's end that ${how}: the run ends with no tab, and the message keeps the rule`, T, async () => {
        await everyStep([0, 1, 2, 4, 8, 16, 32], async (n) => {
            const { w, hash } = await settled();
            const model = holdModel(w);
            assert.ok((await chatSend(w, hash, "go on")).sent);
            assert.ok(await until(model.asked));
            const detached = await w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7));
            assert.ok(detached.data?.queued, `queued: ${JSON.stringify(detached)}`);
            const r = reader(w);
            model.release();
            await micro(n);
            const before = w.turns().length;
            const sending = chatSend(w, hash, TEXT, { files: [PDF] });
            await until(() => r.asked() > 0, 200);
            await ticks(50);
            if (r.asked()) r.answer(reply);
            const send = await answered(w, hash, sending);
            const bad = [];
            const carried = w.turns().slice(before).filter((b) => userCount(b, TEXT));
            if (send.sent && !carried.length) bad.push("answered sent, and no model request carries it");
            if (!send.sent && carried.length) bad.push(`refused ("${send.said}"), and ${carried.length} requests carry it`);
            if (!send.sent && shownAs(w, hash, TEXT).says.length && !shownAs(w, hash, TEXT).lined) bad.push("refused, and shown with no not-sent line");
            if (w.row(hash).page?.tabId != null) bad.push(`the run is on tab ${w.row(hash).page.tabId}`);
            return bad;
        });
    });
}

for (const when of ["while the older move is being made", "after it was held back"]) {
    test(`a newer move to a third tab, asked ${when}, is the one made`, T, async () => {
        const q = await queuedOnLiveTurn();
        const { w, hash } = q;
        const making = holdMove(w, hash, 8);
        const r = reader(w);
        q.release();
        assert.ok(await until(() => w.idle(hash)() && making.holding()));
        assert.equal(w.row(hash).page?.tabId, 7, "the older move is not made yet");
        const sending = { p: sendInReader(w, hash, r) };
        assert.ok(await until(() => r.asked() > 0));
        if (when === "after it was held back") { making.release(); await ticks(100); }
        const newer = await move(w, hash, 10);
        making.release();
        await ticks(50);
        r.answer(UNREADABLE);
        await sending.p;
        await ticks(300);
        const made = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.to);
        assert.deepEqual({ tab: w.row(hash).page?.tabId, made }, { tab: 10, made: [10] }, `the newer move answered ${JSON.stringify(newer)}`);
    });
}

for (const when of ["while the older move is being made", "after it was held back"]) {
    for (const [what, ask, tab] of [
        ["a newer move to the tab the run is already on keeps it there", (w, hash) => move(w, hash, 7), 7],
        ["a newer detach leaves the run with no tab", (w, hash) => w.bg.send({ type: "DETACH_RUN", payload: { runId: hash } }, hudOn(7)), null],
    ]) {
        test(`${what}, asked ${when}, and the older move is never made`, T, async () => {
            const q = await queuedOnLiveTurn();
            const { w, hash } = q;
            const making = holdMove(w, hash, 8);
            const r = reader(w);
            q.release();
            assert.ok(await until(() => w.idle(hash)() && making.holding()));
            assert.equal(w.row(hash).page?.tabId, 7, "the older move is not made yet");
            const sending = { p: sendInReader(w, hash, r) };
            assert.ok(await until(() => r.asked() > 0));
            if (when === "after it was held back") { making.release(); await ticks(100); }
            const newer = await ask(w, hash);
            making.release();
            await ticks(50);
            r.answer(UNREADABLE);
            await sending.p;
            await ticks(300);
            const made = (await w.bg.context.__mlRunLog.all()).filter((e) => e.run === hash && e.kind === "moved").map((e) => e.detail.to);
            const seen = { tab: w.row(hash).page?.tabId ?? null, made, queued: await queuedTab(w, hash) };
            assert.deepEqual(seen, { tab, made: [], queued: undefined }, `the newer request answered ${JSON.stringify(newer)}`);
        });
    }
}

test("while a move waits for a message, it stays queued and no note appears", T, async () => {
    const { w, hash, since } = await moveHeldBack();
    await ticks(200);
    assert.deepEqual({ queued: await queuedTab(w, hash), tab: w.row(hash).page?.tabId, notes: notes(w, hash).slice(since) }, { queued: 8, tab: 7, notes: [] });
});

/** At 59 s after the move was first held back it still waits; at 60 s it is dropped and said on tab 7. */
async function assertDroppedAt60(w, hash, time, since, left) {
    await time.advance(left - 1000);
    assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash), notes: notes(w, hash).slice(since) }, { queued: 8, dropped: [], notes: [] }, "at 59 s");
    await time.advance(1000);
    assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash), notes: notes(w, hash).slice(since), tab: w.row(hash).page?.tabId },
        { queued: undefined, dropped: [DROPPED_HELD], notes: [{ tab: 7, text: NOT_MOVED }], tab: 7 }, "at 60 s");
}

test("a move held back by a send that never finishes is dropped at 60 s, and the tab the run stays on is told", T, async () => {
    const { w, hash, time, since } = await moveHeldBack({ withClock: true });
    await assertDroppedAt60(w, hash, time, since, 60000);
});

test("sends one after another do not extend the 60 s a held-back move waits", T, async () => {
    const { w, hash, time, r, sending, since } = await moveHeldBack({ withClock: true });
    let last = sending;
    // Each new send takes hold before the one before it is refused, so the run is never free.
    for (let i = 0; i < 2; i++) {
        await time.advance(20000);
        const next = sendInReader(w, hash, r, `${TEXT} ${i}`);
        await ticks(100);
        r.answer(UNREADABLE);
        await last;
        last = next;
    }
    // Refusal notes are the sends' own; only the move's note is counted from here.
    const after = notes(w, hash).length;
    assert.deepEqual(notes(w, hash).slice(since).filter((n) => n.text === NOT_MOVED), []);
    await assertDroppedAt60(w, hash, time, after, 20000);
});

/**
 * A run with no tab, its queued move to tab 8 held back by a send that never finishes, watched by the chat page: checked
 * not dropped at 59 s, then advanced to 60 s.
 */
async function noTabDroppedAt60() {
    const { w, hash } = await noTab();
    w.port.send({ type: "events", sub: 5, hash });
    const feed = () => w.port.messages.filter((m) => m.type === "stream" && m.sub === 5 && m.message?.type === "event" && m.message.event.kind === "agent-note").map((m) => m.message.event.text);
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { asking = true; await model.promise; };
    assert.ok((await chatSend(w, hash, "go on")).sent);
    assert.ok(await until(() => asking));
    const queued = await move(w, hash);
    assert.ok(queued.data?.queued, `queued: ${JSON.stringify(queued)}`);
    delete w.hooks.onModel;
    const time = clock(w);
    const making = holdMove(w, hash, 8);
    const r = reader(w);
    model.release();
    assert.ok(await until(() => w.idle(hash)() && making.holding()));
    assert.equal(w.row(hash).page?.tabId ?? null, null, "the move is not made yet");
    void sendInReader(w, hash, r);
    await until(() => r.asked() > 0);
    making.release();
    await ticks(100);
    await time.advance(59000);
    assert.equal(feed().includes(NOT_MOVED), false, "not before 60 s");
    await time.advance(1000);
    return { w, hash, feed };
}

test("a run with no tab whose held-back move is dropped logs it, keeps no tab, and sends the line to no tab", T, async () => {
    const { w, hash } = await noTabDroppedAt60();
    const seen = { dropped: await dropped(w, hash), tab: w.row(hash).page?.tabId ?? null, onTabs: notes(w, hash).filter((n) => n.text === NOT_MOVED) };
    assert.deepEqual(seen, { dropped: [DROPPED_HELD], tab: null, onTabs: [] });
});

test("a run with no tab whose held-back move is dropped says so on the chat page's feed of that session", { ...T, todo: "#2853: worker notes do not reach the chat page" }, async () => {
    const { feed } = await noTabDroppedAt60();
    assert.deepEqual(feed().filter((t) => t === NOT_MOVED), [NOT_MOVED]);
});

test("the 60 s never run against the turn the held send starts: the queued move is made at its first step boundary", T, async () => {
    const { w, hash, time, r, sending } = await moveHeldBack({ withClock: true });
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { if (!asking) { asking = true; await model.promise; } };
    w.script.push(STEP);
    const before = w.turns().length;
    r.answer();
    await until(() => asking);
    await time.advance(61000);
    assert.deepEqual({ asking, queued: await queuedTab(w, hash), dropped: await dropped(w, hash), tab: w.row(hash).page?.tabId }, { asking: true, queued: undefined, dropped: [], tab: 8 },
        "made before the first request, and the model has not answered for 61 s");
    model.release();
    const answer = await answered(w, hash, sending);
    const mine = w.turns().slice(before);
    const seen = { sent: answer.sent, has: mine.map((b) => userCount(b, TEXT)), movedToldIn: mine.map(movedNotes), tab: w.row(hash).page?.tabId,
        notMoved: notes(w, hash).filter((n) => n.text === NOT_MOVED).length };
    assert.deepEqual(seen, { sent: true, has: [1, 1], movedToldIn: [1, 1], tab: 8, notMoved: 0 });
});

// --- the move a run's own navigate queued from no tab ---

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a navigate's queued move from no tab has no deadline: held past 60 s by a send that ${how}, it is still made`, T, async () => {
        const w = world();
        w.script.push({ name: "navigate", args: { url: "https://news.example/" } });
        const start = await w.command({ type: "agent.start", runtime: "local", task: "probe", maxSteps: 1, target: { kind: "detached" } });
        assert.ok(start.ok, JSON.stringify(start));
        const hash = start.data.session.hash;
        const time = clock(w);
        const gate = held();
        let holding = false;
        w.hooks.onTabsGet = async (id) => {
            if (!holding && id === 4243 && !w.state().controllers.includes(hash) && (await w.bg.context.__mlRunLog.all()).some((e) => e.run === hash && e.kind === "nav-opened")) {
                holding = true;
                await gate.promise;
            }
        };
        w.port.send({ type: "events", sub: 7, hash });
        const card = () => w.port.messages.filter((m) => m.type === "stream").map((m) => m.message?.event).find((e) => e?.awaitingApproval && e.tool === "navigate");
        assert.ok(await until(card), "the navigate card");
        assert.ok((await w.command({ type: "approval.answer", session: sessionOf(hash), seq: card().seq, decision: "approve" })).ok);
        assert.ok(await until(() => holding), "the turn ended at its cap and the navigate's move is being made");
        assert.equal(w.row(hash).page?.tabId ?? null, null, "and is not made yet");
        const r = reader(w);
        const sending = chatSend(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        gate.release();
        await ticks(100);
        await time.advance(120000);
        assert.deepEqual({ queued: await queuedTab(w, hash), dropped: await dropped(w, hash) }, { queued: 4243, dropped: [] }, "after 120 s");
        w.script.push(STEP);
        r.answer(reply);
        const answer = await answered(w, hash, sending);
        assert.equal(answer.sent, reply.ok, answer.said);
        assert.equal(w.row(hash).page?.tabId, 4243);
    });
}

// --- the run's tab changes while a message is on its way ---

for (const [who, send] of [["the chat page", chatSend], ["the in-page composer", hudSend]]) {
    test(`a tab replaced under a new id while ${who}'s message is being read: delivered once, on the new id`, T, async () => {
        const { w, hash } = await settled();
        const r = reader(w);
        const before = w.turns().length;
        const sending = send(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        w.bg.replaceTab(7, 70);
        await ticks(50);
        r.answer();
        const answer = await answered(w, hash, sending);
        assert.deepEqual({ sent: answer.sent, requests: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length, sayOn: shownAs(w, hash, TEXT).says.map((e) => e.tab) },
            { sent: true, requests: 1, sayOn: [70] }, answer.said);
    });
}

test("a tab closed while the in-page composer's message is being read refuses it with the detached sentence", T, async () => {
    const { w, hash } = await settled();
    const r = reader(w);
    const before = w.turns().length;
    const sending = hudSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
    w.bg.closeTab(7);
    await ticks(100);
    r.answer();
    const answer = await answered(w, hash, sending);
    assert.deepEqual({ sent: answer.sent, said: answer.said, requests: w.turns().slice(before).filter((b) => userCount(b, TEXT)).length }, { sent: false, said: RUN_DETACHED, requests: 0 });
});

// --- the release deadline of a run with no tab ---

for (const [how, reply] of [["is sent", { ok: true, doc: PDF_DOC }], ["is refused", UNREADABLE]]) {
    test(`a run with no tab is not released while a message is on its way, and that message ${how}`, T, async () => {
        const w = world({ config: { closedRunGraceMin: 1 } });
        const { hash } = await w.bg.context.__mlStartUserRunForTest(7, { task: "probe", files: [PDF], surface: "hud", maxSteps: 5 }, { keep: true });
        assert.ok(await until(() => w.turns().length === 1 && w.idle(hash)() && w.row(hash)?.status === "done"));
        const holds = async () => (await w.bg.context.__mlValues.rows()).filter((row) => [...row.sessions].includes(hash)).length;
        assert.ok(await holds(), "the run holds its file");
        const time = clock(w);
        w.tabs.splice(w.tabs.findIndex((t) => t.id === 7), 1);
        w.bg.closeTab(7);
        const entry = () => w.bg.sessionStore[`ml_release_due:${hash}`];
        assert.ok(await until(() => entry()?.due != null), "the deadline is set");
        const r = reader(w);
        const sending = chatSend(w, hash, TEXT, { files: [PDF] });
        assert.ok(await until(() => r.asked() > 0));
        await time.advance(61000);
        const kept = await holds();
        r.answer(reply);
        const answer = await answered(w, hash, sending);
        assert.ok(kept, "not released while the send was on its way");
        assert.equal(answer.sent, reply.ok, answer.said);
        const due = entry()?.due;
        assert.ok(typeof due === "number" && due > time.now(), `a deadline again: ${JSON.stringify(entry())}`);
    });
}

// --- a finished task's turn and a send ---

test("a finished task's turn that starts during a send takes the message as a steer: the model reads the result and the message once each", T, async () => {
    const { w, hash } = await settled({ config: { taskNotifyOnly: false } });
    const task = w.bg.context.__mlDetachTaskForTest(hash, "python_exec");
    const r = reader(w);
    const before = w.turns().length;
    const sending = chatSend(w, hash, TEXT, { files: [PDF] });
    assert.ok(await until(() => r.asked() > 0));
    const model = held();
    let asking = false;
    w.hooks.onModel = async () => { if (!asking) { asking = true; await model.promise; } };
    w.script.push(STEP);
    task.finish({ text: RESULT });
    assert.ok(await until(() => asking), "the task's turn is asking the model");
    r.answer();
    const answer = await sending;
    model.release();
    await until(w.idle(hash));
    await ticks(200);
    const last = w.turns().slice(before).at(-1);
    assert.deepEqual({ sent: answer.sent, mode: answer.said, text: userCount(last, TEXT), result: JSON.stringify(last.messages).split(RESULT).length - 1 },
        { sent: true, mode: "steer", text: 1, result: 1 });
});
