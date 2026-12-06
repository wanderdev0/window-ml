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
const C = { isPendingGate }, K = { decidedSteps, stepKey, askKey };
const H = "r1", ID = "a" + "0".repeat(24);
const mk = (o) => ({ step: 1, seq: 1, tool: "exec", pending: true, ...o });
const ask = (o) => ({ id: ID, kind: "sh", state: "pending", raisedAt: 0, ...o });
const cases = {
    "own gate waiting": mk({ awaitingApproval: true }),
    "own gate, decided on this surface": mk({ awaitingApproval: true }), // decided below
    "nested ask pending": mk({ asks: [ask()] }),
    "nested ask pending, already answered here": mk({ asks: [ask()] }), // decided below
    "nested ask external": mk({ asks: [ask({ external: true })] }),
    "nested ask bad id": mk({ asks: [ask({ id: "zzz" })] }),
    "nested ask on a step not pending": mk({ pending: false, asks: [ask()] }),
    "awaitingApproval but not pending": mk({ pending: false, awaitingApproval: true }),
    "plain running": mk({}),
};
test("table", () => {
    if (!C) return;
    K.decidedSteps.add(K.stepKey(H, 1));
    const rows = [];
    for (const [name, st] of Object.entries(cases)) {
    K.decidedSteps.clear();
    if (name.includes("decided")) K.decidedSteps.add(K.stepKey(H, 1));
    if (name.includes("answered here")) K.decidedSteps.add(K.askKey(H, 1, ID));
    rows.push({ name, needsPerson: needsPerson(st), asks: asks(st), isPendingGate: C.isPendingGate(H, st) });
    assert.equal(needsPerson(st), asks(st));
    }
    console.table(rows);
});
