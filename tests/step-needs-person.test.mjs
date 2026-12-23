// step-needs-person.test.mjs — one question, "does this step need a person?", asked by three surfaces that answer it differently on purpose.

import { test } from "node:test";
import assert from "node:assert/strict";
import { stepNeedsPerson } from "../src/sidebar/step-needs-person.ts";
import { foldStreaks } from "../src/sidebar/transcript/step-streak.tsx";
import { noteSteps, isSettling } from "../src/sidebar/transcript/step-settle.ts";
import { isPendingGate } from "../src/sidebar/card/card-state.ts";
import { decidedSteps, stepKey, askKey } from "../src/sidebar/ui-kit.tsx";

const ID = "a" + "0".repeat(24);
const ask = (o = {}) => ({ id: ID, kind: "sh", state: "pending", raisedAt: 0, facts: {}, ...o });
const step = (o = {}) => ({ step: 1, seq: 1, tool: "exec", pending: true, ...o });

/** Whether the transcript folds this step into a streak: it stands alone between two that fold when it needs a person. */
const folds = (st) => {
    const turn = (n, s) => ({ step: n, localStep: n, tools: [{ ...s, step: n, seq: n, tool: "exec" }] });
    const out = foldStreaks([turn(1, {}), turn(2, {}), turn(3, st), turn(4, {}), turn(5, {})]);
    return out.length === 1 && out[0].turns.length === 5;
};
let n = 0;
/** Whether settle treats the step as one to leave out of a group a beat after it moved: only a step seen waiting is. */
const settles = (st) => {
    const hash = `needs-person-${++n}`;
    noteSteps(hash, [{ step: 1, seq: 1, tool: "exec", pending: true }], 1000);
    noteSteps(hash, [st], 1010);
    return isSettling(hash, st, 1020);
};
/** The three answers about one step, in the order the PR names them: [streak keeps it out, settle holds it, card shows a gate]. */
const asked = (st, decide) => {
    decidedSteps.clear();
    decide?.();
    return { needs: stepNeedsPerson(st), streakKeepsOut: !folds(st), settleHolds: settles(st), card: isPendingGate("r1", st) };
};

// --- the transcript's two readings are one predicate ---
test("streak and settle both follow stepNeedsPerson, whatever the step's state", () => {
    for (const st of [step({ awaitingApproval: true }), step({ asks: [ask()] }), step({ asks: [ask({ external: true })] }), step({ pending: false, asks: [ask()] }), step({}), step({ pending: false, awaitingApproval: true })]) {
        const r = asked(st);
        assert.equal(r.streakKeepsOut, r.needs, JSON.stringify(st));
        assert.equal(r.settleHolds, r.needs, JSON.stringify(st));
    }
});

// --- where the card is narrower than the transcript, on purpose ---
test("an open gate or a nested ask: transcript and card agree", () => {
    assert.deepEqual(asked(step({ awaitingApproval: true })), { needs: true, streakKeepsOut: true, settleHolds: true, card: true });
    assert.deepEqual(asked(step({ asks: [ask()] })), { needs: true, streakKeepsOut: true, settleHolds: true, card: true });
});

test("decided on THIS surface: the card goes at once, the transcript holds the step open until the worker's event clears it", () => {
    const own = asked(step({ awaitingApproval: true }), () => decidedSteps.add(stepKey("r1", 1)));
    assert.deepEqual(own, { needs: true, streakKeepsOut: true, settleHolds: true, card: false });
    const nested = asked(step({ asks: [ask()] }), () => decidedSteps.add(askKey("r1", 1, ID)));
    assert.deepEqual(nested, { needs: true, streakKeepsOut: true, settleHolds: true, card: false });
});

test("an EXTERNAL ask is answered elsewhere: no card here, the step still waits on a person", () => {
    assert.deepEqual(asked(step({ asks: [ask({ external: true })] })), { needs: true, streakKeepsOut: true, settleHolds: true, card: false });
});

test("an ask whose id fails ASK_ID cannot be answered: no card, the step is still held open", () => {
    assert.deepEqual(asked(step({ asks: [ask({ id: "zzz" })] })), { needs: true, streakKeepsOut: true, settleHolds: true, card: false });
});

test("an ask on a step that is no longer running: held open by the transcript, no card", () => {
    assert.deepEqual(asked(step({ pending: false, asks: [ask()] })), { needs: true, streakKeepsOut: true, settleHolds: true, card: false });
});

test("nobody needs a person for a plain running step, or a gate flag on a step that is not running", () => {
    for (const st of [step({}), step({ pending: false, awaitingApproval: true })]) {
        assert.deepEqual(asked(st), { needs: false, streakKeepsOut: false, settleHolds: false, card: false });
    }
});
