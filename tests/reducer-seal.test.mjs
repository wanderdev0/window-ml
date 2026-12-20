// reducer-seal.test.mjs — the sidebar reducer's seal on a finished agent run: what an agent-step arriving after the run's agent-result may change.
import test from "node:test";
import assert from "node:assert/strict";
import { onDebug } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";

// --- a finished run's own late step (found by flaky-ci, red on main aec9d93d) ---

test("the run stays done after its own final-answer step lands late", () => {
    sessionMap.clear();
    const h = "5ea10001", t0 = 1_000_000;
    // A finished answer with no tool step: the result counts 0 steps, while the final-answer step goes out as step 1,
    // stamped before the result, and reaches the reducer after it.
    onDebug({ kind: "agent", id: h, ts: t0, save: false, session: { hash: h, turn: 0 }, task: "say something", model: "fake-model", maxSteps: 10, config: null });
    onDebug({ kind: "agent-result", id: h, ts: t0 + 20, save: false, session: { hash: h, turn: 0 }, summary: "first answer", steps: 0 });
    let s = sessionMap.get(h);
    assert.equal(s?.status, "ok");
    assert.equal(s?.ended, true);
    assert.equal(s?.summary, "first answer");
    onDebug({ kind: "agent-step", id: h, ts: t0 + 10, save: false, session: { hash: h, turn: 1 }, step: 1, localStep: 1, usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, reasoning: undefined });
    s = sessionMap.get(h);
    assert.equal(s?.status, "ok", "the run stays done after its own final-answer step lands late");
    assert.equal(s?.ended, true);
});

// --- one turn's end told twice: the page caller's copy and the worker's (#2527) ---

const hashOf = (n) => `5ea2000${n}`;
const begin = (h, ts, over = {}) => onDebug({ kind: "agent", id: h, ts, save: false, session: { hash: h, turn: 0 }, task: "probe", model: "fake-model", maxSteps: 10, config: null, ...over });
const finish = (h, ts, over = {}) => onDebug({ kind: "agent-result", id: h, ts, save: false, session: { hash: h, turn: 1 }, summary: "The page in this run's tab crashed, so the turn ended.", steps: 1, ...over });
const answersOf = (h) => sessionMap.get(h)?.answers || [];

test("the page's copy of a turn's end and the worker's are one result, in either order", () => {
    // The two copies differ only in what the key leaves out (their stamps here): the panel admits the first, either way.
    const page = {}, worker = {};
    for (const [order, copies] of [["page then worker", [page, worker]], ["worker then page", [worker, page]]]) {
        sessionMap.clear();
        const h = hashOf(order === "page then worker" ? 1 : 2);
        begin(h, 1_000);
        finish(h, 1_010, copies[0]);
        finish(h, 1_020, copies[1]);
        assert.equal(answersOf(h).length, 1, `${order}: one answer`);
        assert.equal(sessionMap.get(h)?.ended, true);
    }
});

test("a Retry in one generation, with no step, on an ended session answering a different result is admitted", () => {
    sessionMap.clear();
    const h = hashOf(3);
    begin(h, 1_000);
    finish(h, 1_010, { summary: "", steps: 0, error: "The request failed." });
    assert.equal(sessionMap.get(h)?.ended, true);
    // Nothing re-opens the session first: no step, no message. The result alone is told apart, by its key.
    finish(h, 1_020, { summary: "second try answered", steps: 0 });
    assert.deepEqual(answersOf(h).map((a) => a.text), ["", "second try answered"]);
});

test("two crash-ended turns with the person's message between them are both shown", () => {
    sessionMap.clear();
    const h = hashOf(4);
    begin(h, 1_000);
    finish(h, 1_010);
    onDebug({ kind: "agent-say", id: h, ts: 1_015, save: false, session: { hash: h, turn: 1 }, text: "try again" });
    finish(h, 1_020);
    assert.equal(answersOf(h).length, 2);
});

test("a Retry on an ended session (an agent start with resumed) answering an identical result is admitted", () => {
    sessionMap.clear();
    const h = hashOf(5);
    begin(h, 1_000);
    finish(h, 1_010, { summary: "", steps: 0, error: "The request failed." });
    begin(h, 1_015, { resumed: true });
    finish(h, 1_020, { summary: "", steps: 0, error: "The request failed." });
    assert.equal(answersOf(h).length, 2);
});
