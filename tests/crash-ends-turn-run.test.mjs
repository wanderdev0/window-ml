// crash-ends-turn-run.test.mjs — a worker-built run whose page crashes under a tool call: the turn ends after that step, the
// rest of the step is not sent, and the run stays held, resumable and movable (MOVE_RUN.md, "A crash ends the turn").
//
// Each test is a run in the real bundle (`dist/background.js` in node:vm, tests/helpers.js `loadBackground`). The crash is
// played as Chrome shows it (tests/e2e/page-health.spec.mjs): the send loses its channel and the tab reads `unloaded`, not
// discarded.
import { test } from "node:test";
import assert from "node:assert";
import { CRASH_SUMMARY, exec, startCrashedRun as start, tick, until } from "./crash-run-harness.mjs";

const T = { timeout: 30000 };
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
