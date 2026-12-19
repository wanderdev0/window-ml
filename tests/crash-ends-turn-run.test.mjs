// crash-ends-turn-run.test.mjs — a worker-built run whose page crashes under a tool call: the turn ends after that step, the
// rest of the step is not sent, and the run stays held, resumable and movable (MOVE_RUN.md, "A crash ends the turn").
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`). The crash is
// played as Chrome shows it (tests/e2e/page-health.spec.mjs): the send loses its channel and the tab reads `unloaded`, not
// discarded.
import { test } from "node:test";
import assert from "node:assert";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { jsonResponse, loadBackground } = require("./helpers");

const SITE_URL = "https://site.example/page";
const OTHER_URL = "https://other.example/page";
const T = { timeout: 30000 };
const tick = () => new Promise((r) => setTimeout(r, 0));
const CRASH_UNSENT = "Not run: this turn ended because the page in this run's tab crashed.";
const CRASH_SUMMARY = "The page in this run's tab crashed, so the turn ended.";
/** Not read-only, so it goes to the gate and then to the page. */
const exec = { name: "exec", args: { js: "document.body.remove()" } };
const shellOn = (tabId) => ({ tab: { id: tabId, url: SITE_URL }, url: SITE_URL, origin: "https://site.example", frameId: 0 });
async function until(done, cap = 4000) { for (let i = 0; i < cap && !done(); i++) await tick(); return done(); }

/**
 * A worker-built run on tab 7. Each model step is a list of calls (`steps`, then "done"). Tab 7 crashes at its
 * `crashAt`-th exec: from then on every page send to it loses its channel and the tab reads unloaded.
 */
async function start({ steps = [], crashAt = 1, indexedDB } = {}) {
    const script = steps.map((s) => s);
    const crashed = new Set();
    let execs = 0, bg;
    bg = loadBackground({
        config: { chatUrl: "http://host/api/chat/completions", apiKey: "k", model: "m", apiFormat: "openai", debugMode: "off" },
        ...(indexedDB ? { indexedDB } : {}),
        openTabs: [
            { id: 7, windowId: 3, active: true, url: SITE_URL, title: "Site" },
            { id: 8, windowId: 3, active: false, url: OTHER_URL, title: "Other" },
        ],
        onTabsGet: (id, answer) => { if (crashed.has(id) && answer) { answer.status = "unloaded"; answer.discarded = false; } },
        onFetch: async (call) => {
            if (call.url.endsWith("/api/models")) return jsonResponse({ data: [{ id: "m" }] });
            if (!call.url.includes("/chat/completions")) return jsonResponse({});
            const step = script.shift();
            if (!step) return jsonResponse({ choices: [{ message: { content: "done" } }] });
            return jsonResponse({ choices: [{ message: { content: null, tool_calls: step.map((c, i) => ({ id: `c${Math.random()}-${i}`, type: "function", function: { name: c.name, arguments: JSON.stringify(c.args) } })) } }] });
        },
        onTabMessage: async (t, msg) => {
            if (msg.type === "ML_DEBUG_TO_PAGE" && msg.event?.awaitingApproval) void bg.send({ type: "SET_APPROVAL", payload: { runId: msg.event.id, seq: msg.event.seq, decision: true } }, shellOn(t));
            if (crashed.has(t) && (msg.type === "RUN_TOOL_IN_PAGE" || msg.type === "ADOPT_RUN_NOW")) throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
            if (msg.type === "ADOPT_RUN_NOW") return { pageInfo: "" };
            if (msg.type !== "RUN_TOOL_IN_PAGE") return undefined;
            if (msg.payload.finish || msg.payload.renderOnly || msg.payload.precheck || msg.payload.readonlyTry) return {};
            if (msg.payload.name === "exec" && t === 7 && ++execs === crashAt) {
                crashed.add(7);
                throw new Error("A listener indicated an asynchronous response by returning true, but the message channel closed before a response was received");
            }
            return { result: `ran on ${t}` };
        },
    });
    bg.commit?.(7, { documentId: "doc-7", url: SITE_URL });
    bg.commit?.(8, { documentId: "doc-8", url: OTHER_URL });
    const { hash } = await bg.context.__mlStartUserRunForTest(7, { task: "probe", surface: "hud", maxSteps: 6 });
    const results = () => bg.tabMessages.map((a) => a[1]).filter((m) => m?.type === "ML_DEBUG_TO_PAGE" && m.event?.kind === "agent-result" && m.event.id === hash).map((m) => m.event);
    const modelCalls = () => bg.calls.filter((c) => c.url.includes("/chat/completions"));
    const settledNow = (n) => () => results().length >= n && !bg.context.__mlRunStateForTest().controllers.includes(hash);
    assert.ok(await until(settledNow(1)), "the first turn settles");
    return { bg, hash, script, crashed, results, modelCalls, settledNow };
}
/** The tool results the model read in the given chat call. */
const toolResults = (call) => (call?.body.messages ?? []).filter((m) => m.role === "tool").map((m) => String(m.content));

// --- a crash under a step's call ends the turn after that step ---

test("a crash under the first of a step's two execs: the second is not sent, the model is asked nothing more, the turn says it ended on a crash", T, async () => {
    const r = await start({ steps: [[exec, exec]] });
    const [res] = r.results();
    assert.equal(res.summary, CRASH_SUMMARY);
    assert.ok(!res.error, "settled as a turn that ended, not a failure");
    assert.equal(r.modelCalls().length, 1, "no model call after the crash's step");
    const sent = r.bg.tabMessages.filter(([t, m]) => t === 7 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec" && !m.payload.precheck && !m.payload.readonlyTry && !m.payload.renderOnly);
    assert.equal(sent.length, 1, "only the first exec reached the page");
    assert.ok(r.bg.context.__mlRunStateForTest().bgRuns.includes(r.hash), "the run is held: resumable and movable");
});

test("a turn whose page did not crash is unchanged: both execs run and the model answers", T, async () => {
    const r = await start({ steps: [[exec, exec]], crashAt: 99 });
    const [res] = r.results();
    assert.equal(res.summary, "done");
    assert.equal(r.modelCalls().length, 2);
});

// --- the next turn: what it reads, and a tab still crashed ---

test("a send to a run whose tab is still crashed starts no turn: the adopt finds no page, the message is taken back, the model is not asked", T, async () => {
    const r = await start({ steps: [[exec, exec]] });
    r.script.push([exec]);
    const sent = await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
    assert.equal(sent, "none");
    for (let i = 0; i < 50; i++) await tick();
    assert.equal(r.modelCalls().length, 1, "no model call");
    assert.equal(r.results().length, 1, "no second turn");
    assert.ok(r.bg.context.__mlRunStateForTest().bgRuns.includes(r.hash), "still held, so the move is still offered");
});

test("the latch lives one turn: once the turn a crash ended has settled the run's state shows no crash, and its next turn (moved to another tab) runs to its answer unlatched", T, async () => {
    const { IDBFactory } = await import("fake-indexeddb");
    // A clean first turn, kept, so the turn the crash ends writes the history the move reads (as the row below).
    const r = await start({ steps: [[exec]], crashAt: 2, indexedDB: new IDBFactory() });
    r.bg.context.__mlKeepSessionForTest(r.hash);
    r.script.push([exec, exec]);
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "again", surface: "hud" });
    assert.ok(await until(r.settledNow(2)), "the crash's turn ends");
    assert.equal(r.results()[1].summary, CRASH_SUMMARY, "on the crash");
    const latched = async () => (await r.bg.send({ type: "DUMP_RUN_STATE", payload: { run: r.hash } }, { url: "chrome-extension://test/chat.html" })).data.entries.find((e) => e.id === "run.crashedThisTurn")?.value;
    assert.equal(await latched(), undefined, "the settle cleared the latch");
    await new Promise((res) => setTimeout(res, 100));
    const port = r.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash: r.hash }, target: { kind: "tab", tabId: 8 } } });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index")), "the move is answered");
    r.script.push([exec, exec]);
    const calls = r.modelCalls().length;
    assert.equal(await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" }), "turn");
    assert.ok(await until(r.settledNow(3)), "the next turn ends");
    assert.equal(r.results()[2].summary, "done", "the next turn was not ended by the crash before it");
    assert.equal(r.modelCalls().length, calls + 2, "both of the next turn's model calls were made");
    assert.equal(await latched(), undefined);
});

// --- a crash-ended run moves (MOVE_RUN.md: the offer is the move) ---

test("a run whose turn ended on a crash: session.resume onto another tab adopts it there, and its next turn runs there", T, async () => {
    const { IDBFactory } = await import("fake-indexeddb");
    // The first turn runs; the session is kept, so the turn the crash ends writes the history session.resume reads.
    const r = await start({ steps: [[exec]], crashAt: 2, indexedDB: new IDBFactory() });
    r.bg.context.__mlKeepSessionForTest(r.hash);
    r.script.push([exec]);
    await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "again", surface: "hud" });
    assert.ok(await until(r.settledNow(2)), "the second turn ends");
    assert.equal(r.results()[1].summary, CRASH_SUMMARY, "on the crash");
    await new Promise((res) => setTimeout(res, 100));
    const port = r.bg.connect("ml-sessions", { url: "chrome-extension://test/chat.html" });
    port.send({ type: "cmd", id: 1, command: { type: "session.resume", session: { runtime: "local", hash: r.hash }, target: { kind: "tab", tabId: 8 } } });
    assert.ok(await until(() => port.messages.some((m) => m.id === 1 && m.type !== "index")), "the command is answered");
    const answer = port.messages.find((m) => m.id === 1 && m.type !== "index");
    assert.ok(!answer.error, JSON.stringify(answer));
    r.script.push([exec]);
    const since = r.bg.tabMessages.length;
    const sent = await r.bg.context.__mlUserRunActionForTest(r.hash, "send", { text: "go on", surface: "hud" });
    assert.equal(sent, "turn");
    assert.ok(await until(r.settledNow(3)), "the next turn ends");
    const after = r.bg.tabMessages.slice(since);
    assert.ok(after.some(([t, m]) => t === 8 && m?.type === "RUN_TOOL_IN_PAGE" && m.payload?.name === "exec"), "its exec went to the new tab");
    assert.equal(r.results()[2].summary, "done", "and the turn answered");
    // What the moved turn's first model call read: the crash, as the crashed exec's result, in the history it continues.
    const read = toolResults(r.modelCalls().at(-2));
    assert.ok(read.some((c) => /crashed/.test(c)), JSON.stringify(read));
});
