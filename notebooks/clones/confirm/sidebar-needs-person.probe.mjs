import { test } from "node:test";
import assert from "node:assert";
// verbatim copies (module-private): step-streak.tsx:176-177 and step-settle.ts:27
const needsPerson = (st) => (!!st.awaitingApproval && !!st.pending) || !!st.asks?.some((a) => a.state === "pending");
const asks = (st) => (!!st.awaitingApproval && !!st.pending) || !!st.asks?.some((a) => a.state === "pending");
// card-state.ts imports a generated file absent in this worktree (pkg-shipped.gen), so bodies are copied verbatim:
const ASK_ID = /^a[0-9a-f]{24}$/; // src/approval-key.ts:10
const decidedSteps = new Set(); const stepKey = (h, s) => `${h}:${s}`; const askKey = (h, s, i) => `${stepKey(h, s)}#${i}`; // ui-kit.tsx:427-429
// card-state.ts:147-148
const pendingAskOf = (hash, st) => st.pending && st.seq != null ? st.asks?.find((a) => a.state === "pending" && !a.external && typeof a.id === "string" && ASK_ID.test(a.id) && !decidedSteps.has(askKey(hash, st.seq, a.id))) : undefined;
// card-state.ts:151-152
const isPendingGate = (hash, st) => !!(st.pending && st.awaitingApproval && !(st.seq != null && decidedSteps.has(stepKey(hash, st.seq)))) || !!pendingAskOf(hash, st);

const H = "r1", ID = "a" + "0".repeat(24);
const mk = (o) => ({ step: 1, seq: 1, tool: "exec", pending: true, ...o });
const ask = (o) => ({ id: ID, kind: "sh", state: "pending", raisedAt: 0, ...o });

// One row per constructed state. `decided` is what the surface has recorded in decidedSteps before the call.
// transcript = needsPerson (and asks), card = isPendingGate.
const states = [
    { name: "own gate waiting", st: mk({ awaitingApproval: true }), transcript: true, card: true },
    { name: "own gate, decided on this surface", st: mk({ awaitingApproval: true }), decided: stepKey(H, 1), transcript: true, card: false },
    { name: "nested ask pending", st: mk({ asks: [ask()] }), transcript: true, card: true },
    { name: "nested ask pending, already answered here", st: mk({ asks: [ask()] }), decided: askKey(H, 1, ID), transcript: true, card: false },
    { name: "nested ask external", st: mk({ asks: [ask({ external: true })] }), transcript: true, card: false },
    { name: "nested ask bad id", st: mk({ asks: [ask({ id: "zzz" })] }), transcript: true, card: false },
    { name: "nested ask on a step not pending", st: mk({ pending: false, asks: [ask()] }), transcript: true, card: false },
    { name: "awaitingApproval but not pending", st: mk({ pending: false, awaitingApproval: true }), transcript: false, card: false },
    { name: "plain running", st: mk({}), transcript: false, card: false },
];
const run = (s) => {
    decidedSteps.clear();
    if (s.decided) decidedSteps.add(s.decided);
    return { needsPerson: needsPerson(s.st), asks: asks(s.st), isPendingGate: isPendingGate(H, s.st) };
};

// --- needsPerson and asks are one predicate ---
test("needsPerson and asks agree on every constructed state", () => {
    for (const s of states) {
        const r = run(s);
        assert.equal(r.needsPerson, r.asks, s.name);
    }
});

// --- the states where the card and the transcript agree ---
for (const s of states.filter((x) => x.transcript === x.card)) {
    test(`agree: ${s.name} (transcript ${s.transcript}, card ${s.card})`, () => {
        const r = run(s);
        assert.equal(r.needsPerson, s.transcript);
        assert.equal(r.isPendingGate, s.card);
    });
}

// --- the states where they disagree (five): the transcript holds the step open, the card is gone ---
const disagree = states.filter((x) => x.transcript !== x.card);
for (const s of disagree) {
    test(`disagree: ${s.name} (transcript ${s.transcript}, card ${s.card})`, () => {
        const r = run(s);
        assert.equal(r.needsPerson, s.transcript);
        assert.equal(r.asks, s.transcript);
        assert.equal(r.isPendingGate, s.card);
        assert.notEqual(r.needsPerson, r.isPendingGate);
    });
}

test("exactly five states disagree, all with the transcript true and the card false", () => {
    assert.equal(disagree.length, 5);
    assert.deepEqual(disagree.map((s) => s.name), [
        "own gate, decided on this surface",
        "nested ask pending, already answered here",
        "nested ask external",
        "nested ask bad id",
        "nested ask on a step not pending",
    ]);
    for (const s of disagree) assert.deepEqual([s.transcript, s.card], [true, false]);
});
