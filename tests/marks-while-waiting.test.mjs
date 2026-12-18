// marks-while-waiting.test.mjs — the pause marks show only while the ask is actually WAITING: the card's own reading of that
// (`AskList`: a pending ask the person has not just answered here, on a run the runtime still holds) decides, so a card that
// says "This run ended before anyone answered" is never beside an arrow on the code.
import { test } from "node:test";
import assert from "node:assert/strict";
import { pausedSite } from "../src/sidebar/transcript/ask-card.tsx";
import { decidedSteps, askKey } from "../src/sidebar/ui-kit.tsx";

const SITE = { line: 3, col: 14, endLine: 3, endCol: 38 };
const step = (state = "pending") => ({ step: 1, seq: 7, tool: "python_exec", pending: true, asks: [{ id: "a0123456789abcdef01234567", kind: "sh", facts: {}, state, raisedAt: 1, site: SITE }] });

// --- the marks follow the card: a pending ask, not answered here, on a run the runtime still holds ---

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

// --- several asks waiting at once: pausedSites gives every one, numbered as the cards are ---
import { pausedSites } from "../src/sidebar/transcript/ask-card.tsx";
const SITE2 = { line: 4, col: 0, endLine: 4, endCol: 10 };
const two = (s1 = "pending", s2 = "pending") => ({ step: 1, seq: 7, tool: "python_exec", pending: true, asks: [
    { id: "a0123456789abcdef01234567", kind: "sh", facts: {}, state: s1, raisedAt: 1, site: SITE },
    { id: "a1123456789abcdef01234567", kind: "sh", facts: {}, state: s2, raisedAt: 2, site: SITE2 }] });

test("two waiting asks give both sites, numbered 1 and 2 of 2, each carrying its ask's id", () => {
    assert.deepEqual(pausedSites(two(), "h1", true).map(({ ask, n, of, ...s }) => [ask, n, of, s]),
        [["1:7:a0123456789abcdef01234567", 1, 2, SITE], ["1:7:a1123456789abcdef01234567", 2, 2, SITE2]]);
});

test("one waiting ask gives its site with no number", () => {
    const [s] = pausedSites(two("allowed"), "h1", true);
    assert.equal(pausedSites(two("allowed"), "h1", true).length, 1);
    assert.equal(s.n, undefined);
    assert.deepEqual({ line: s.line, col: s.col, endLine: s.endLine, endCol: s.endCol }, SITE2);
});

test("the card's numbering counts a waiting ask that has no site, so badge and card agree", () => {
    const st = two(); delete st.asks[0].site;
    const [s] = pausedSites(st, "h1", true);
    assert.deepEqual([s.n, s.of], [2, 2]);
});

test("a run the runtime no longer holds gives no site for either ask", () => {
    assert.deepEqual(pausedSites(two(), "h1", false), []);
});

test("an ask just answered here drops out while the other stays", () => {
    const st = two();
    decidedSteps.add(askKey("h1", st.seq, st.asks[0].id));
    try { assert.deepEqual(pausedSites(st, "h1", true).map((s) => s.ask), [`1:7:${st.asks[1].id}`]); }
    finally { decidedSteps.delete(askKey("h1", st.seq, st.asks[0].id)); }
});
