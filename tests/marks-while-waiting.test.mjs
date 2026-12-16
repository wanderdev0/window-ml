// marks-while-waiting.test.mjs — the pause marks show only while the ask is actually WAITING: the card's own reading of that
// (`AskList`: a pending ask the person has not just answered here, on a run the runtime still holds) decides, so a card that
// says "This run ended before anyone answered" is never beside an arrow on the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pausedSite } from "../src/sidebar/transcript/ask-card.tsx";
import { decidedSteps, askKey } from "../src/sidebar/ui-kit.tsx";

const SITE = { line: 3, col: 14, endLine: 3, endCol: 38 };
const step = (state = "pending") => ({ step: 1, seq: 7, tool: "python_exec", pending: true, asks: [{ id: "a0123456789abcdef01234567", kind: "sh", facts: {}, state, raisedAt: 1, site: SITE }] });

test("a waiting ask on a live run gives its site", () => {
    assert.deepEqual(pausedSite(step(), "h1", true), SITE);
});

test("a run that ended or was stopped (the runtime no longer holds it) gives none, though the ask is still `pending`", () => {
    assert.equal(pausedSite(step(), "h1", false), undefined);
});

test("an ask the person just answered here gives none, before the worker's event lands", () => {
    const st = step();
    decidedSteps.add(askKey("h1", st.seq, st.asks[0].id));
    try { assert.equal(pausedSite(st, "h1", true), undefined); }
    finally { decidedSteps.delete(askKey("h1", st.seq, st.asks[0].id)); }
});

test("an answered ask, or a step with no asks, gives none", () => {
    assert.equal(pausedSite(step("allowed"), "h1", true), undefined);
    assert.equal(pausedSite({ step: 1, tool: "python_exec" }, "h1", true), undefined);
});
