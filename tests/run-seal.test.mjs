// run-seal.test.mjs — stepReopens, the one rule for whether an agent-step re-opens a run its agent-result sealed, over every input combination.
import test from "node:test";
import assert from "node:assert/strict";

const { stepReopens } = await import("../src/session/run-seal.ts");

// --- the rule, enumerated: sealed x pending x step vs endedStep x ts vs endedTs x endedTs present ---

const ENDED_STEP = 5, ENDED_TS = 1000;
const rel = (base, r) => base + (r === "below" ? -1 : r === "above" ? 1 : 0);
// The rule restated from its description, without calling the function: an unsealed run always re-opens; a sealed one only on a DONE step past
// endedStep, and, when the seal carries a stamp, stamped strictly after it.
const expected = ({ ended, pending, step, ts, hasTs }) => {
    if (!ended) return true;
    if (pending) return false;
    if (step !== "above") return false;
    if (!hasTs) return true;
    return ts === "above";
};

test("stepReopens: every combination of sealed, pending, step, ts and a recorded endedTs", () => {
    let n = 0;
    for (const ended of [true, false]) for (const pending of [true, false]) for (const step of ["below", "equal", "above"]) for (const ts of ["below", "equal", "above"]) for (const hasTs of [true, false]) {
        const seal = { ended, endedStep: ENDED_STEP, ...(hasTs ? { endedTs: ENDED_TS } : {}) };
        const ev = { step: rel(ENDED_STEP, step), pending, ts: rel(ENDED_TS, ts) };
        assert.equal(stepReopens(seal, ev), expected({ ended, pending, step, ts, hasTs }), JSON.stringify({ seal, ev }));
        n++;
    }
    assert.equal(n, 72);
});

test("stepReopens: a seal with no endedTs (a restored session) ignores the ts, so a done step past endedStep re-opens whatever it is stamped", () => {
    for (const ts of [-1, 0, 1000, 2 ** 40]) {
        assert.equal(stepReopens({ ended: true, endedStep: -1 }, { step: 0.5, ts }), true, `ts ${ts}`);
        assert.equal(stepReopens({ ended: true, endedStep: 3 }, { step: 4, ts }), true, `ts ${ts}`);
        assert.equal(stepReopens({ ended: true, endedStep: 3 }, { step: 3, ts }), false, `ts ${ts}`);
        assert.equal(stepReopens({ ended: true, endedStep: 3, endedTs: undefined }, { step: 4, ts }), true, `ts ${ts}, explicit undefined`);
    }
});

test("stepReopens: a step with no step number counts as 0, and a result stamped 0 is a stamp, not an absent one", () => {
    assert.equal(stepReopens({ ended: true, endedStep: -1 }, { ts: 1 }), true);
    assert.equal(stepReopens({ ended: true, endedStep: 0 }, { ts: 1 }), false);
    assert.equal(stepReopens({ ended: true, endedStep: 0, endedTs: 0 }, { step: 1, ts: 0 }), false);
    assert.equal(stepReopens({ ended: true, endedStep: 0, endedTs: 0 }, { step: 1, ts: 1 }), true);
});
