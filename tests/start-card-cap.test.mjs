// start-card-cap.test.mjs — how many start cards may wait: what an origin is answered when it asks to start an agent
// depends on that origin's own cards only (docs/spec/SITE_ACCESS_SLICE3.md, 3.1).
//
// The worker runs in the real bundle (node:vm, mocked chrome). "A card" is an `agent-start-ask` event sent to a tab.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground, runIdOf } = require("./helpers");
const { START_REFUSED, START_ASKS_MAX, PAGE_TURN_BUDGET } = await import("../src/agent-start.ts");

const T = { timeout: 30000 };
const A = "https://a.example", B = "https://b.example", C = "https://c.example", D = "https://d.example";
const config = { chatUrl: "http://host/api/chat/completions", apiKey: "sk-test", model: "default-model", apiFormat: "openai", ocrModel: "", debugMode: "off" };
const TOOLS = [{ name: "findByText", description: "find", parameters: { type: "object", properties: {} }, requiresApproval: false, capabilities: [] }];
const EXEC = { name: "exec", description: "run js", parameters: { type: "object", properties: { js: { type: "string" } } }, requiresApproval: true, capabilities: [] };
const payload = (runId, extra = {}) => ({ runId, task: `task of ${runId}`, systemPrompt: "S", tools: TOOLS, model: "m", think: null, maxSteps: 4,
    autoApprovePython: false, autoApproveReadonly: false, surface: "off", ...extra });
/** The top document of `origin` in a tab, as the browser stamps its messages. */
const page = (origin, tab) => ({ tab: { id: tab, url: `${origin}/` }, url: `${origin}/`, origin, frameId: 0, documentId: `doc-${tab}` });

async function until(fn, n = 500) { for (let i = 0; i < n && !fn(); i++) await new Promise((r) => setTimeout(r, 2)); return fn(); }
const flush = async (n = 8) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };

/** A worker where A to D may use window.ml at the "ask" level (`levels` overrides), with tabs 1 to 12 open. */
function world({ levels = {}, timeoutMs = 20000 } = {}) {
    const events = [], models = [];
    const at = { [A]: "ask", [B]: "ask", [C]: "ask", [D]: "ask", ...levels };
    const bg = loadBackground({
        config, siteGate: true, siteAgents: null, session: {},
        openTabs: Array.from({ length: 12 }, (_, i) => ({ id: i + 1, url: `${A}/`, title: "t" })),
        local: { ml_site_schema: 2, ml_site_always: [A, B, C, D], ml_site_agents: Object.fromEntries(Object.entries(at).filter(([, v]) => v)) },
        onFetch: (call) => {
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            models.push(call.body.messages);
            return jsonResponse({ choices: [{ message: { content: "done" } }] });
        },
        onTabMessage: async (tabId, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE") events.push({ tabId, ...JSON.parse(JSON.stringify(msg.event)) });
            if (msg.type === "RUN_TOOL_IN_PAGE") return msg.payload.finish ? { result: "" } : { result: "ok" };
            return undefined;
        },
    });
    bg.context.__mlStartAskTimeoutMsForTest = timeoutMs;
    const cards = (origin) => events.filter((e) => e.kind === "agent-start-ask" && (!origin || e.ask.origin === origin));
    /** Ask to start: `{ card }` once its card is up, else the answer the page got. */
    const start = async (origin, tab, runId = `r${tab}`, extra = {}, type = "START_RUN") => {
        let answer = null;
        const done = bg.send({ type, payload: type === "START_RUN" ? payload(runIdOf(runId), extra) : { runId: runIdOf(runId), ...extra } }, page(origin, tab)).then((r) => { answer = r; return r; });
        const had = cards().length;
        await until(() => answer || cards().length > had);
        return cards().length > had ? { card: cards().at(-1), done } : { answer, done };
    };
    const decide = async (card, decision) => {
        void bg.send({ type: "SET_START_APPROVAL", payload: { requestId: card.ask.requestId, decision } }, { tab: { id: card.tabId, url: `${A}/` }, url: `${A}/`, frameId: 0 });
        await flush();
    };
    return { bg, models, events, cards, start, decide };
}
/** Raise `n` cards of `origin`, one per tab from `tab` up. */
async function fill(w, origin, n, tab = 1) {
    const out = [];
    for (let i = 0; i < n; i++) { const r = await w.start(origin, tab + i); assert.ok(r.card, `card ${i + 1} of ${origin} was not raised: ${JSON.stringify(r.answer)}`); out.push(r); }
    return out;
}

// --- one origin's number ---

test("an origin's start past its own limit is refused with the text and raises no card", T, async () => {
    const w = world();
    await fill(w, A, START_ASKS_MAX);
    const past = await w.start(A, 10);
    assert.equal(past.answer?.error, START_REFUSED.tooMany);
    assert.equal(w.cards(A).length, START_ASKS_MAX);
    assert.equal(START_REFUSED.tooMany, "Refused: this site already has 3 agent starts waiting for an answer. Try again later.");
    assert.equal(w.models.length, 0);
});

for (const [how, end] of [
    ["is answered", async (w, r) => { await w.decide(r[0].card, "deny"); }],
    ["is closed with its tab", async (w, r) => { w.bg.closeTab(r[0].card.tabId); await flush(); }],
]) test(`an origin at its limit may ask again once one of its cards ${how}`, T, async () => {
    const w = world();
    const up = await fill(w, A, START_ASKS_MAX);
    assert.equal((await w.start(A, 10)).answer?.error, START_REFUSED.tooMany);
    await end(w, up);
    await up[0].done;
    assert.ok((await w.start(A, 11)).card, "no card after one of the three ended");
});

test("an origin at its limit may ask again once a card of its own expires", T, async () => {
    const w = world({ timeoutMs: 20000 });
    w.bg.context.__mlStartAskTimeoutMsForTest = 400;
    const [first] = await fill(w, A, 1);
    w.bg.context.__mlStartAskTimeoutMsForTest = 20000;
    await fill(w, A, START_ASKS_MAX - 1, 2);
    assert.equal((await w.start(A, 10)).answer?.error, START_REFUSED.tooMany);
    assert.equal((await first.done).error, START_REFUSED.unanswered);
    assert.ok((await w.start(A, 11)).card, "no card after one of the three expired");
});

// --- another origin's cards change nothing ---

for (const n of [0, 1, START_ASKS_MAX]) test(`an origin's start raises its card with ${n} of another origin's waiting`, T, async () => {
    const w = world();
    await fill(w, A, n);
    const b = await w.start(B, 9);
    assert.ok(b.card, `B was answered ${JSON.stringify(b.answer)}`);
    assert.equal(b.card.tabId, 9);
    await w.decide(b.card, "allow");
    assert.equal((await b.done).data?.summary, "done");
});

test("four origins with a card each: all four are drawn, and each tab lists its own", T, async () => {
    const w = world();
    for (const [i, o] of [A, B, C, D].entries()) await fill(w, o, 1, i + 1);
    assert.deepEqual(w.cards().map((c) => [c.tabId, c.ask.origin]), [[1, A], [2, B], [3, C], [4, D]]);
    for (const [i, o] of [A, B, C, D].entries()) {
        const got = await w.bg.send({ type: "START_ASKS", payload: { tabId: i + 1 } }, { url: "chrome-extension://test/popup.html" });
        assert.deepEqual(JSON.parse(JSON.stringify(got.data.asks.map((x) => x.origin))), [o]);
    }
});

// --- which asks count ---

test("a turn past the page budget and a widened turn count against the same number", T, async () => {
    const w = world();
    const budget = await w.start(A, 1, "more");
    await w.decide(budget.card, "allow");
    assert.equal((await budget.done).data?.summary, "done");
    const wide = await w.start(A, 2, "wide");
    await w.decide(wide.card, "allow");
    await wide.done;
    for (let i = 0; i < PAGE_TURN_BUDGET; i++) assert.ok(!(await w.start(A, 1, "more", { task: `t${i}` }, "RESUME_RUN")).card, `turn ${i + 1} asked`);
    const more = await w.start(A, 1, "more", { task: "one more" }, "RESUME_RUN");
    assert.equal(more.card?.ask.kind, "more", JSON.stringify(more.answer));
    const change = await w.start(A, 2, "wide", { tools: [...TOOLS, EXEC] });
    assert.equal(change.card?.ask.kind, "change", JSON.stringify(change.answer));
    assert.ok((await w.start(A, 3)).card, "the third card");
    assert.equal((await w.start(A, 4)).answer?.error, START_REFUSED.tooMany);
    assert.ok((await w.start(B, 5)).card, "another origin's card");
});

test("an origin without the agent level raises no card and takes no place", T, async () => {
    const w = world({ levels: { [B]: null } });
    for (const tab of [6, 7, 8]) assert.equal((await w.start(B, tab)).answer?.error, START_REFUSED.noLevelStart(B));
    assert.equal(w.cards().length, 0);
    await fill(w, A, START_ASKS_MAX);
});

test("a frame of one origin inside another origin's tab raises no card", T, async () => {
    const w = world();
    let answer = null;
    void w.bg.send({ type: "START_RUN", payload: payload("framed") }, { ...page(A, 1), tab: { id: 1, url: `${B}/` }, frameId: 5, documentId: "doc-frame" }).then((r) => { answer = r; });
    await until(() => answer || w.cards().length, 150);
    assert.equal(w.cards().length, 0, "a card was raised for a frame");
    assert.ok(answer?.error, "the frame's start was not refused");
});
