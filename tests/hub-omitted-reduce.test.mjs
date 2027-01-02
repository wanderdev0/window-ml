// hub-omitted-reduce.test.mjs — an event a hub SLIMMED (fit-event.ts) reduced by the client's own reducer: every kind's
// stub (`omitted: "all"`, identity only) and its slimmed form are read without a throw, and a gate that arrived as the
// stub is never answerable here. The client is the one the chat page and the phone app both bundle.

import test from "node:test";
import assert from "node:assert/strict";
import { onDebug, forgetSessionReduced } from "../src/sidebar/debug-reducer.ts";
import { sessionMap } from "../src/sidebar/store.ts";
import { ownGateWaiting, gateOnComputer } from "../src/sidebar/step-needs-person.ts";
import { fitEvent } from "../src/session/fit-event.ts";

const KINDS = ["agent", "agent-cap", "agent-config", "agent-note", "agent-notice-say", "agent-person", "agent-result", "agent-say", "agent-say-seen", "agent-site", "agent-site-say", "agent-spend", "agent-start-ask", "agent-start-decided", "agent-step", "agent-stream", "agent-task-say", "agent-tasks", "agent-turn", "agent-wait", "chat", "chat-error", "chat-result", "chat-stream", "session-resumed"];
const ident = (hash, kind) => ({ kind, id: hash, ts: 2000, save: true, session: { hash, turn: 0 }, step: 1, seq: 1 });
const pad = "x".repeat(50_000);
/** The stub fitEvent itself makes of a kind, from an event with every field it could carry, far over the budget. */
const stubOf = (hash, kind) => fitEvent({ ...ident(hash, kind), tool: "exec", pending: true, awaitingApproval: true, arguments: { a: pad }, text: pad, request: { model: "m", messages: [{ role: "user", content: pad }] }, config: { pad }, ...(kind === "agent-start-ask" ? { ask: { requestId: "r1", kind: "start", origin: "https://a.example", task: pad, lines: [], model: "m", budget: 5, pageTurns: 3, since: 1, expiresMs: 60_000 } } : {}) }, 900);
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

// --- a site's start ask, cut: inert in every app over a hub ---

test("a start ask cut to fit is reduced like any start ask, and no app over a hub draws its buttons: the chat page has no answerStart", async () => {
    const { hostServices } = await import("../src/chat/host-services.ts");
    const h = "startcut";
    forgetSessionReduced(h);
    const ev = stubOf(h, "agent-start-ask");
    assert.equal(ev.approvalOnComputer, true);
    onDebug(ev);
    assert.equal(sessionMap.get(h).startAsk.ask.requestId, "r1");
    // card-start.tsx draws the card only `if (s.startAsk && services().answerStart)`, and only the extension's services
    // provide answerStart (services-ext.ts): what an app of every version reads over a hub has none.
    // The services the chat page, the web build and the phone's embed install (client.tsx, web.tsx, native-embed.tsx).
    const any = new Proxy(() => {}, { get: (t, k) => (k === "then" ? undefined : any), apply: () => any });
    assert.equal(hostServices(any, any).answerStart, undefined);
});

// --- what a reader calls answerable is what the runtime asked, after fitEvent ---

const { isPendingGate } = await import("../src/sidebar/card/card-state.ts");
const { stepNeedsPerson } = await import("../src/sidebar/step-needs-person.ts");
const { CARD_FIELDS } = await import("../src/session/fit-event.ts");
const PIC = `data:image/png;base64,${"A".repeat(50_000)}`;
const ASK = (over = {}) => ({ id: "a" + "1".repeat(24), kind: "sh", facts: { argv: ["cat", "x"] }, state: "pending", raisedAt: 1, ...over });
/** Every way a step can be waiting on a person, each with a picture in one field its card draws. */
const DECISIONS = [
    ["own gate, picture in arguments", { awaitingApproval: true, arguments: { code: "upload(img)", img: PIC } }],
    ["own gate, picture in askWhy", { awaitingApproval: true, arguments: { code: "x" }, askWhy: { kind: "policy", text: "t", shown: PIC } }],
    ["own gate, picture in argIssues", { awaitingApproval: true, arguments: { code: "x" }, argIssues: [{ path: "img", shown: PIC }] }],
    ["an inner ask, picture in its facts", { arguments: { code: "x" }, asks: [ASK({ facts: { argv: ["upload", PIC] } })] }],
    ["an inner ask, picture in the step's arguments", { arguments: { code: "x", img: PIC }, asks: [ASK()] }],
];

for (const kind of KINDS) {
    test(`${kind}: every event a reader calls answerable after fitEvent has its card exactly as the runtime asked, at every budget`, () => {
        for (const [what, fields] of DECISIONS) {
            for (const budget of [1_500, 20_000, 200_000]) {
                const hash = `d${kind}${budget}`.replace(/[^a-z0-9]/g, "").slice(0, 16);
                forgetSessionReduced(hash);
                onDebug(kind.startsWith("chat") ? chatStart(hash) : agentStart(hash));
                // Each kind with what its reducer needs to read it at all (a start ask its `ask`, a chat its `request`).
                const needs = kind === "agent-start-ask" ? { ask: { requestId: "r1", kind: "start", origin: "https://a.example", task: "t", lines: [], model: "m", budget: 5, pageTurns: 3, since: 1, expiresMs: 60_000 } }
                    : kind === "chat" ? { streaming: false, config: {}, request: { model: "m", messages: [] } } : {};
                const ev = { ...ident(hash, kind), tool: "exec", pending: true, result: "r".repeat(3_000), ...needs, ...fields };
                const out = fitEvent(ev, budget);
                if (out === null) continue;
                onDebug(out);
                const st = sessionMap.get(hash)?.steps?.find((s) => s.seq === 1);
                if (!st || !(isPendingGate(hash, st) || stepNeedsPerson(st))) continue;
                // What the card draws: the decision's own fields (a step's identity is the reducer's to rewrite).
                for (const k of ["tool", ...Object.keys(fields)]) {
                    assert.ok(CARD_FIELDS.includes(k), `${k} is a card field`);
                    assert.deepEqual(st[k], ev[k], `${what} at ${budget}: answerable here, but ${k} is not what was asked`);
                }
            }
        }
    });
}

test("an app released before `omitted` (1.0.0) given a whole gate with a picture in its arguments draws it as before: answerable, every argument there", () => {
    const hash = "oldgatepic000001";
    forgetSessionReduced(hash);
    onDebug(agentStart(hash));
    const gate = { ...ident(hash, "agent-step"), tool: "python_exec", pending: true, awaitingApproval: true, arguments: { code: "upload(img)", img: `data:image/png;base64,${"A".repeat(4_000)}` } };
    const out = fitEvent(gate, 200_000);
    assert.equal(out, gate, "it fits, so it goes as it is");
    onDebug(out);
    const st = sessionMap.get(hash).steps.find((s) => s.seq === 1);
    assert.equal(oldOwnGateWaiting(st), true);
    assert.deepEqual(st.arguments, gate.arguments);
});

// --- the stub says "waits on the computer" only while an answer is awaited ---


test("a stub says it waits on the computer only while an answer is awaited: never for a step whose asks are all settled, nor for a decided start", () => {
    const states = [
        ["running, its ask approved", true, "approved", false],
        ["running, its ask denied", true, "denied", false],
        ["running, its ask expired", true, "expired", false],
        ["done, its ask approved", false, "approved", false],
        ["running, its ask pending", true, "pending", true],
    ];
    for (const [what, pending, state, waits] of states) {
        const hash = ("s" + what).replace(/[^a-z]/g, "").slice(0, 16);
        forgetSessionReduced(hash);
        onDebug(agentStart(hash));
        const ev = { ...ident(hash, "agent-step"), tool: "exec", pending, arguments: { a: pad }, asks: [ASK({ state, facts: { argv: ["x".repeat(5_000)] } })] };
        const out = fitEvent(ev, 900);
        assert.equal(out.omitted, "all", `${what}: the stub`);
        assert.equal(out.approvalOnComputer === true, waits, `${what}: approvalOnComputer`);
        onDebug(out);
        const st = sessionMap.get(hash).steps.find((s) => s.seq === 1);
        assert.equal(gateOnComputer(st), waits, `${what}: the phone's note`);
    }
    // A start ask's answer travels on its own event (agent-start-decided); the ask event itself never carries one.
    for (const outcome of ["allowed", "denied", "expired"]) {
        const out = fitEvent({ ...ident("decided000000001", "agent-start-decided"), requestId: "r1", outcome, extra: pad }, 900);
        assert.equal(out.approvalOnComputer, undefined, `a start ${outcome}: no note`);
    }
});
