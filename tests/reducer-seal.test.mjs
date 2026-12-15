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
