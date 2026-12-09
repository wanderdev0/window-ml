// hub-omitted-reduce.test.mjs — an event a hub SLIMMED (fit-event.ts) reduced by the client's own reducer: every kind's
// stub (`omitted: "all"`, identity only) and its slimmed form are read without a throw, and a gate that arrived as the
// stub is never answerable here. The client is the one the chat page and the phone app both bundle.

import test from "node:test";
import assert from "node:assert/strict";
import { onDebug, forgetSessionReduced } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { ownGateWaiting, gateOnComputer } from "../src/sidebar/step-needs-person.ts";
import { fitEvent } from "../src/session/fit-event.ts";

const KINDS = ["agent", "agent-cap", "agent-config", "agent-note", "agent-person", "agent-result", "agent-say", "agent-say-seen", "agent-site", "agent-site-say", "agent-start-ask", "agent-start-decided", "agent-step", "agent-stream", "agent-task-say", "agent-tasks", "agent-turn", "agent-wait", "chat", "chat-error", "chat-result", "chat-stream", "session-resumed"];
const ident = (hash, kind) => ({ kind, id: hash, ts: 2000, save: true, session: { hash, turn: 0 }, step: 1, seq: 1 });
const pad = "x".repeat(50_000);
/** The stub fitEvent itself makes of a kind, from an event with every field it could carry, far over the budget. */
const stubOf = (hash, kind) => fitEvent({ ...ident(hash, kind), tool: "exec", pending: true, awaitingApproval: true, arguments: { a: pad }, text: pad, request: { model: "m", messages: [{ role: "user", content: pad }] }, config: { pad } }, 600);
/** How an app released before `omitted` existed decides a gate is answerable (step-needs-person.ts as it was). */
const oldOwnGateWaiting = (st) => !!st.awaitingApproval && !!st.pending;
const agentStart = (hash) => ({ kind: "agent", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, task: "do it", model: "m", maxSteps: 5, config: {} });
const chatStart = (hash) => ({ kind: "chat", id: hash, ts: 1000, save: true, session: { hash, turn: 0 }, streaming: false, config: {}, request: { model: "m", messages: [{ role: "user", content: "hi" }] } });

// --- every kind's stub, after a start and as the first thing a client sees ---

for (const kind of KINDS) {
    test(`the stub of ${kind} is reduced without a throw, after its session's start and with no start at all`, () => {
        const a = `a${kind}`.slice(0, 16), b = `b${kind}`.slice(0, 16);
        forgetSessionReduced(a); forgetSessionReduced(b);
        const stub = stubOf(a, kind);
        if (kind === "agent-start-ask") { assert.equal(stub, null, "no stub: it is not sent"); return; }
        assert.equal(stub.omitted, "all");
        onDebug(kind.startsWith("chat") ? chatStart(a) : agentStart(a));
        onDebug(stub);
        onDebug({ ...stubOf(b, kind) });
        const st = sessionMap.get(a)?.steps?.at(-1);
        if (st) assert.equal(oldOwnGateWaiting(st), false, "an older app draws no buttons for it either");
    });
}

// --- slimmed: the bulk gone, the rest read as usual ---

test("a chat start whose request was slimmed of its pictures keeps the person's words", () => {
    const h = "chatslim";
    forgetSessionReduced(h);
    const ev = { ...chatStart(h), request: { model: "m", messages: [{ role: "user", content: "what is this", images: [`data:image/png;base64,${"A".repeat(50_000)}`] }], images: [`data:image/png;base64,${"A".repeat(50_000)}`] } };
    onDebug(fitEvent(ev, 2_000));
    assert.equal(sessionMap.get(h).turns[0].user, "what is this");
});

test("a gate that arrived as the stub waits on the computer: no card here; a slimmed gate with its card is answerable", () => {
    const h = "gatestub";
    forgetSessionReduced(h);
    onDebug(agentStart(h));
    onDebug(stubOf(h, "agent-step"));
    const st = sessionMap.get(h).steps.at(-1);
    assert.equal(ownGateWaiting(st), false, "never buttons for a call whose arguments are not here");
    assert.equal(oldOwnGateWaiting(st), false, "nor in an app released before this");
    assert.equal(gateOnComputer(st), true);
    const k = "gatecard";
    forgetSessionReduced(k);
    onDebug(agentStart(k));
    onDebug({ ...ident(k, "agent-step"), pending: true, awaitingApproval: true, tool: "exec", arguments: { code: "1" }, omitted: ["result"] });
    const card = sessionMap.get(k).steps.at(-1);
    assert.equal(ownGateWaiting(card), true);
    assert.deepEqual(card.omitted, ["result"]);
});

test("a say slimmed of its picture keeps its words and says what it lost", () => {
    const h = "sayslim";
    forgetSessionReduced(h);
    onDebug(agentStart(h));
    onDebug({ kind: "agent-say", id: h, ts: 3000, save: true, session: { hash: h, turn: 0 }, text: "look", omitted: ["images"] });
    const say = sessionMap.get(h).says.at(-1);
    assert.equal(say.text, "look");
    assert.deepEqual(say.omitted, ["images"]);
});
